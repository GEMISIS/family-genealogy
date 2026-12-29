# Family history on AWS: build spec

A private, login-gated family-history site at **family.example.org** (configurable), deployed with
AWS CDK from a private GitHub repo. Everything about the family (names, dates, photos, stories)
sits behind a login with a second factor. A relative joins with an invite an administrator made for
them (one person, one use, at most 30 days), or with an account an administrator made in the user
pool. Signed-in people can browse, search sub-trees, add to their own story, suggest additions with
sources, and connect an MCP client. An admin approves suggestions before they become part of the
record. The record itself lives in a SQL database (Aurora DSQL); nothing about the family is in git.
The same site also runs without AWS, as one process on a machine of the operator's ("A site on a machine of one's own"). Where this
file names an AWS service, that section says what stands in its place there.

This file is the contract between the parts. If you are building one part, build to this; if the
contract is wrong or missing something, fix the spec in the same change and say so in your report.

## Repo layout (repo root = this folder's parent)

```
tools/              the data build (TypeScript, run with tsx; generic, no family in it): build.ts merges a workspace's
                    research into the built data, photos.ts makes the pictures, assemble-site.ts makes the static site,
                    rebuild.ts runs the whole chain; tests beside them.
                    Every tool takes the workspace from --workspace, FH_WORKSPACE, ./family-history when it exists,
                    else ./sample, and the family config from --config, FH_CONFIG, <workspace>/family.config.json,
                    else ./family.config.json (tools/lib/workspace.ts)
sample/             an invented family in the workspace shape (31 people, five generations, a step-relation, a lead,
                    living people, two placeholder pictures, sources, actions, walls, four journeys): what the tests,
                    the local dev server and the screenshots use. Committed; its built output is git-ignored
family.config.example.json   the family config, as the sample's (committed). family.config.json is the real one: git-ignored
family-history/     the PRIVATE workspace: research, stories, photographs, archive, built output. Git-ignored entirely;
                    nothing in the repository depends on it being there. A workspace has this shape:
  research/         _baseline/{people,sources}.json (the first tree), <branch>/findings*.json, _supplements/ (hand-checked
                    additions; and journeys.json and structured.json, which the database import reads), _walls/, _actions.json,
                    _source-numbers.json (written by the build, and to be kept: "Source numbers")
  stories/          one JSON per chapter; it cites the research's sources by their keys ("Citing sources in a chapter")
  photos/           originals, and p/*.jpg + manifest.json once tools/photos.ts has run
  site/data/*.json  built data (people, sources, media, stories, meta, places, service, visit, actions, walls) — rebuilt;
                    the static site reads it, and it is what the database import loads
  site/p/*.jpg      built images — rebuilt
  api-data/*.json   built data for the API only (copies.json: which saved copy of each source exists);
                    outside site/ on purpose, so the static artifact never carries it — rebuilt
  archive/          the saved copies of every cited source (synced to the archive bucket)
web/                the browser app: HTML, CSS and TypeScript (web/src), bundled by esbuild (web/build.ts,
                    `npm run build:web`) into ES modules in web/dist (git-ignored). ONE codebase, two modes:
                    static (data files beside the page; used for the Claude artifact) and
                    api (everything through /api with a login; used on AWS)
services/api/       the Lambdas (TypeScript): the site API (auth, tree, suggestions, admin, MCP server, OAuth), the
                    image function (re-encodes uploaded pictures) and the nightly export
db/                 schema/NNN_name.sql (the database migrations) and seed/*.json (generic history and wars; no family)
infra/              AWS CDK app (TypeScript)
scripts/            deploy, db-migrate, db-seed, import-workspace, db-verify-import, db-export, db-bootstrap-admin,
                    create-account, make-admin, publish-data (pictures), sync-archive, check-public; for a self-hosted
                    site local-admin, local-backup, local-import
self-host.example.conf   the settings of a self-hosted site, each explained (committed; the real one is in its data folder)
docs/               this spec, database.md, deploy.md, self-hosting.md, mcp.md
.github/workflows/  ci.yml (check-public, typecheck, tests, web build, offline cdk synth with cdk-nag; no deploy)
```

The repository is TypeScript only: no `.js`, `.mjs`, `.py` or `.sh` files are committed (SQL migrations and JSON
seed and sample data aside).

Node 26 runtime for Lambda (`nodejs26.x`; the same major version is used for development, tests and CI), TypeScript strict, npm workspaces at the repo root
(`infra`, `services/api`). No secrets, account ids or personal email addresses in git:
deployment settings live in `infra/config.json` (git-ignored; `infra/config.example.json` is committed).

**Nothing about one family is in git either.** Who the family is (title, the people at the root, branches, who
is living, home states, their own villages for the gazetteer, the photographs of the first tree) is
`family.config.json`; the record itself is the workspace. Code, tests, docs and screenshots use the invented
family in `sample/`. `npx tsx scripts/check-public.ts` enforces it: it reads the private record when it is present
and fails if any file git would commit holds a person's name, a surname, a person or branch id, a town, county or
burial ground from it, the deployment's domain, an AWS account id, an email address outside the documentation
domains, or a path under an ignored data path. States, countries and historical jurisdictions are geography and
are not checked; an ordinary word that is also a family surname or town is allowed by listing it under
`publicCheck.allow` in the private config (so the allow-list cannot leak what it allows). Run it before every
push ([research-files.md](research-files.md#before-you-push)).

## AWS architecture (single region: us-east-1)

- **CloudFront** distribution on the custom domain (IPv4 only; ACM cert, Route 53 alias A in the
  existing `family.example.org` hosted zone, looked up by name).
  - default behaviour → **S3 site bucket** (private, OAC): the app shell only (`web/index.html`, `css/`, `img/`,
    `geo/` and the built bundle `dist/`; not `src/`, `build.ts` or `tsconfig.json`), which
    contains **no family data and no family names**. SPA fallback: a CloudFront Function on this
    behaviour only (not distribution-wide 403/404 error pages, which would also replace the API's own
    403/404 JSON with `index.html`) serves `/index.html` for a GET or HEAD whose path has no file
    extension and is not under a reserved prefix (the app's clean addresses; see "Addresses" under
    Browser app), `/invite.html` for `/invite`. A missing file with an extension (e.g. `/dist/nope.js`)
    or a path under a reserved folder returns S3's 403.
    The deployment never uploads `web/data/**`, `web/p/**` or `web/js/config.js`; it writes
    `js/config.js` as `window.FH = {"mode":"api","title":<siteTitle>,"shortName":<siteShortName, when set>,"geo":<boolean>}` (`geo` = the map
    geometry files `web/geo/*.json` are in the shell; the app never asks for them otherwise).
  - `/api/*`, `/mcp`, `/oauth/*`, `/.well-known/*`, `/robots.txt`, `/s/*` (share links) → **API Gateway HTTP API** → one Lambda
    (`services/api`), caching disabled, all cookies/query strings/headers except Host forwarded.
  - security headers policy (applied to every response, API included, overriding the origin's; `/s/*` has a
    stricter one, see "Share links"):
    HSTS, nosniff, `X-Frame-Options: DENY`, referrer-policy same-origin,
    `Permissions-Policy` (camera/mic/geolocation/payment off), `X-Robots-Tag: noindex, nofollow`, and
    CSP: `default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com;
    style-src-attr 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:
    https://<data bucket>.s3.us-east-1.amazonaws.com https://<data bucket>.s3.amazonaws.com;
    connect-src 'self' https://<data bucket>.s3.us-east-1.amazonaws.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; upgrade-insecure-requests`.
    The one host in `connect-src` is there for one request: the presigned `PUT` that sends an attachment
    straight to the upload quarantine (see "Help wanted"). `form-action` is still unset, as explained below.
    **No third-party script source**: `script-src` is `'self'` alone. The map libraries the Places globe uses
    (d3-array, d3-geo, topojson-client) are npm dependencies bundled into the app's own chunks, loaded only when
    the map geometry files exist. The globe is our own code on a 2D canvas: no WebGL, no map tiles, no remote
    images. The only other hosts in the policy are Google Fonts (stylesheet and font files) and the data bucket
    (images and the one upload). The local dev server sends the same policy (minus HSTS,
    `upgrade-insecure-requests` and the bucket hosts) so violations show up locally.
    Consequences for code: no inline `<script>` or `<style>` elements and no `on*=` handlers anywhere
    (including HTML the Lambda serves, e.g. the OAuth consent page — use `style="…"` attributes or
    `/css/*.css`); `form-action` is deliberately not set because `POST /oauth/authorize` redirects to
    MCP clients' (often `http://localhost`) callbacks.
- **Aurora DSQL** cluster (single Region, serverless, no VPC, deletion protection, point-in-time recovery for
  `dbRecoveryDays`): **the record**. People, links, sources, pictures' rows, chapters, journeys, the structured
  records, accounts, invites, suggestions and the change log (`docs/database.md`). The functions sign in with IAM
  (`dsql:DbConnect`) as the database roles `fh_api` (rows, never the schema), `fh_export` (read only) and `fh_copier` (sources and
  their files only).
- **S3 data bucket** (private, versioned, block public access, SSE): `media/*` images, `uploads/*`
  (attachments) and `exports/<date>/*.ndjson` (the nightly export of every table, kept 35 days). Never exposed
  through CloudFront; the Lambda hands out short-lived presigned URLs for images and attachments. Attachments
  arrive by presigned `PUT` from the site's own pages into `uploads/quarantine/` (a CORS rule allows `PUT` with a
  `content-type` header from the site origin only; a lifecycle rule expires that prefix after 3 days and its older
  versions a day later); a sent suggestion's files are moved to `uploads/attached/` (pictures rewritten without
  metadata; that prefix expires after 180 days, older versions a day later), and an approved attachment is copied
  from there to `uploads/approved/<suggestion id>/`. Expired delete markers under `uploads/` are removed. No JSON of the record is kept here:
  `data/*.json` of earlier deploys is read by nothing (`scripts/publish-data.ts --prune-old-record` removes it).
- **S3 archive bucket** (private, versioned): cached copies of sources (`<workspace>/archive`),
  synced by a script, scans an administrator attached to a source, and the pages the site fetched itself
  (`web/`: "Pages cited on the site", under "Saved copies"). Never exposed through CloudFront: for a
  signed-in person the Lambda hands out a five-minute presigned link to one object under `sources/`, `cache/` or `web/`
  (`GET /api/sources/{n}/copy`, `GET /api/sources/{n}/files/{fileId}`). The Lambda writes there only to copy an
  approved scan into `sources/`, and deletes there only when an administrator removes a file for good.
- **DynamoDB** table (on-demand, PITR on, deletion protection, `pk`/`sk` strings, TTL attribute `ttl`
  (epoch seconds), one GSI named **`gsi1`** with keys `gsi1pk`/`gsi1sk`, projection ALL): **only what expires by
  itself**: a sign-in between the password and the second factor, a registration waiting for its code, rate
  counters, personal and OAuth tokens, OAuth clients and codes. Nothing of the record, no accounts, no invites.
- **Three Lambda functions** (Node 26, arm64): `api` (the site API, MCP and OAuth; 1024 MB, 29 s; keeps the tree
  in memory), `image` (re-encodes an uploaded picture with sharp, strips all metadata, and rewrites an attached
  picture without its metadata, and draws the card of a share link's preview; 1536 MB, 60 s; invoked by
  `api` only) and `export` (the nightly export; 512 MB, 120 s; an EventBridge rule at 08:15 UTC).
- **Cognito user pool**: email sign-in, **two-factor sign-in required** (MFA `ON`:
  authenticator app, and emailed codes once the pool sends through SES; see "Two-factor sign-in and
  invites"). **Self sign-up is off** (`AllowAdminCreateUserOnly`) and there are **no Lambda triggers**: a user
  comes to exist only when the api Lambda creates one for a registration that carries an administrator's invite,
  or when an administrator creates one in the pool directly (the console, or `scripts/create-account.ts`).
  **The `admins` group is the source of truth for admin rights**: the API reads it from the verified ID token on
  every request; putting a user in the group (console, `scripts/make-admin.ts`, or the Users page) makes them an
  administrator, and nothing in the stack's configuration or environment names anyone. Custom attributes
  `custom:birth_surname` and `custom:person_id` (who the account is in the tree, when an administrator sets it
  at creation; the app client's tokens can neither read nor write it). One app client, **with a secret**, and only
  `ALLOW_ADMIN_USER_PASSWORD_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH` (so the browser never talks to Cognito; the
  Lambda does, with IAM). Without a secret a member could take their own refresh token to Cognito's public API and
  change their address or second factor there, or delete their user, with no notice and no audit entry. The Lambda
  reads the secret with `DescribeUserPoolClient` at the first call that needs it and keeps it for the life of the
  function (when Cognito refuses the proof it is read again, at most once a minute, and if it was changed the call is
  made once more); it is in no template, environment variable, output or log. Every call on the client proves it:
  `SECRET_HASH` / `SecretHash` = base64(HMAC-SHA256(secret, username + client id)) over the username that call sends
  (the address for the password, the reset and the emailed code; `USER_ID_FOR_SRP` for a challenge) and, for a
  refresh, which sends none, over the user's `sub`; `RevokeToken` takes the secret itself. The refresh cookie
  therefore holds `<sub>.<refresh token>` (`aws/cognito.ts`). A hash Cognito refuses is a `500` and an `error` line,
  not "wrong password"; on a refresh it means the cookie was changed, and is an ordinary `401`.
  Token revocation on; ID token 1 h (renewed silently); refresh token 365 days; a sign-in may wait 15 minutes between the
  password and the second factor (`AuthSessionValidity`). Password: min 10, mixed case + digit. Account
  recovery: email first, phone second (never "email only", which Cognito does not combine with emailed
  sign-in codes).
  Deletion protection on; `RETAIN` on stack delete.
- Stateful things (the database cluster, buckets with data, table, user pool) use `RemovalPolicy.RETAIN`.
- **Cost and failure watch** (`infra/lib/monitoring.ts`): a monthly AWS Budgets budget (`budgetUsd`) and alarms on
  the API's errors, the nightly export and what becomes of the account's mail, emailed to `alertEmail` when one is set; with an `alertEmail` and the web
  firewall on, one more on the requests the firewall blocks.
- `infra/config.json`: `{ "awsProfile": "default", "account": "…", "region": "us-east-1",
  "domainName": "family.example.org", "hostedZoneName": "family.example.org",
  "siteTitle": "Family history", "siteShortName": "", "emailFrom": "", "emailViaSes": false, "dbRecoveryDays": 7, "budgetUsd": 10,
  "alertEmail": "", "webFirewall": true, "memberChanges": "at-once", "offline": false }`.
  `apiMaxConcurrency` (optional, not set by default; 10 to 1000) is the api function's reserved concurrency.
  `webFirewall` (default `true`) puts the web firewall in front of the distribution ("Sessions and security model").
  `emailFrom` (default `no-reply@<domainName>`; its domain must be inside the hosted zone) is the sender of the
  pool's emails; `emailViaSes` switches the pool from Cognito's built-in sender to SES and turns emailed
  sign-in codes and emailed invitations on (leave it `false` until SES has verified the domain and granted production access). The site is served at the apex of
  the hosted zone. `memberChanges` says what becomes of a change a member makes by hand: `at-once` (the default) or
  `approve-first`, the rules from before 28 Dec 2026 ("By hand, and through an assistant"). It took the place of
  `selfContributions`, which is no longer read: a configuration that still has it gets the default. **There is no
  `adminEmails` and no email address of a person anywhere in the configuration**: the first administrator is made
  in the user pool (docs/deploy.md, "Become the first admin"). `offline: true` (or env
  `CI=true`) skips the Route 53 lookup so CI can synthesize without AWS credentials; such a template
  is never deployed. The deploy script checks that the profile's account is the one in the config,
  prints the account and asks before deploying.
- **SES** (`infra/lib/email.ts`): one domain identity for the domain of `emailFrom`, with Easy DKIM, verified by
  three CNAME records under `_domainkey` that the stack adds to the hosted zone. No MX record, no SPF/TXT record
  and no custom MAIL FROM domain are created or changed. With `emailViaSes: false` the pool keeps sending with
  the default Cognito sender (about 50 emails/day, which cannot carry sign-in codes); with `true` the pool's
  `EmailConfiguration` points at the identity (`From: "<siteTitle>" <emailFrom>`) and `EMAIL_OTP` joins
  `SOFTWARE_TOKEN_MFA` in `EnabledMfas`. The API's own mail carries a configuration set (`EMAIL_CONFIGURATION_SET`): Amazon
  stops writing to an address that bounced or complained, and each of those is told to the alert topic when there is an
  `alertEmail`. Two alarms watch the account's bounce and complaint rates, which count all of its mail. Stack outputs
  `EmailIdentity`, `EmailFrom`.

## Sessions and security model

- Browser auth is cookie-based (BFF). Signing in is two steps for everyone: the password, then a second
  factor (a code from an authenticator app or an emailed code). **The session cookies are set only when the
  second factor has succeeded.** Between the two steps the browser holds one cookie, `fh_mfa` (a random handle;
  `HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=900`), and the sign-in itself (with Cognito's
  session string) waits in the table as `SIGNIN#<sha256(handle)>`/`META`; page script can read neither. After
  the second factor the Lambda sets:
  - `fh_id` = Cognito ID token; `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=3600`
  - `fh_rt` = Cognito refresh token; `HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=31536000`
- Every request to a protected route verifies `fh_id` (signature, issuer, audience, `token_use=id`,
  expiry) with `aws-jwt-verify`. Expired → 401 `{error:"expired"}`; the app calls
  `POST /api/auth/refresh` and retries once.
- CSRF: all non-GET `/api/*` requests must carry header `X-FH: 1` and, when an `Origin` header
  is present, it must equal the site origin. (`/oauth/token`, `/oauth/register`, `/mcp` are exempt:
  they are not cookie-authenticated.)
- MCP and API-by-token auth: `Authorization: Bearer <token>` where the token is an opaque random
  string issued by our OAuth server or created as a personal access token. Only a SHA-256 hash is
  stored. Bearer tokens are accepted only on `/mcp`.
- Admin = member of Cognito group `admins` (claim `cognito:groups`).
- Rate limits: a web firewall on the distribution (AWS WAF, `infra/lib/firewall.ts`; config `webFirewall`, default
  `true`) limits each client address over 5 minutes: 150 requests to what needs no sign-in (`/api/auth/*`,
  `/oauth/register`, `/oauth/token`, `/oauth/authorize`, `/s/*`; however the path is written) and 3,500 to anything
  at all, the site's own files included. Over a limit
  the answer is `429`, a line of plain text with `Retry-After` and `X-FH-Blocked: 1`. Behind it API Gateway throttles the whole API (burst
  1,000, rate 500/s), one bucket for everyone: three dozen addresses at their limit leave a sixth of it to the family. The
  config's optional `apiMaxConcurrency` (not set by default) caps how many requests the api function works on at once. With `webFirewall: false` there are no per-address limits and the throttle
  is burst 50, rate 20/s: one anonymous client can use it up and hold the site at `429` for everyone. The API's own
  `execute-api` address is outside the firewall, so the function refuses whatever comes that way: with `EDGE_KEY` set, a
  request whose `x-fh-edge` is not that value (compared in constant time) gets `403`, `text/plain` `Forbidden`,
  `cache-control: no-store`, before its path, cookies or body are looked at and before the app is built
  (`services/api/src/handler.ts`; docs/deploy.md, "The firewall"). Without `EDGE_KEY`, as on the local server, nothing is refused. Login/registration errors are generic; a sign-in
  ends after 5 wrong second-factor codes and an account may try 30 codes a day (`429 too_many_attempts`), on
  top of Cognito's own lockout.
- Living people and children: shown in full like everyone else (family decisions, 24 Dec 2026; see the
  final section), within the research bounds. The data marks them `living: 1` / `minor: 1` only so the app
  can say "Living"; neither the API nor the app holds anything back because of those flags.

### How much one member can do in a day

Every daily number, by account (a day is a UTC day; past it the answer is `429`, and nothing is written). What an
assistant sends counts as its member's own. An administrator's own changes to a page have no daily number.

| What | A day | Beside that | Where |
|---|---|---|---|
| Changes to one's own page that apply at once, each change of a set by itself; the square of one's own picture; an entry of My story | 100 together | 10 sources a change (20 for a life story) | `OWN_CHANGES_PER_DAY` |
| Changes to other people's pages, at once or sent: family links, new people, names on pictures, stories, journeys and records included | 100 | 5 waiting about one person | `OTHERS_CHANGES_PER_DAY`, `WAITING_PER_PERSON` |
| Agreeing to changes others sent (turning one down is not counted) | 200 | | `ANSWERS_PER_DAY` |
| Sets of changes | 30 | 10 waiting; 40 changes and 20 records each | `SETS_PER_DAY`, `MAX_SETS_WAITING` |
| Files: uploads, and pictures and scans an assistant names by address | 30 | 15 MB each; 4 a call by address; 10 with one suggestion | `UPLOADS_PER_DAY` |
| Cited pages the site copies by itself | 30 (300 for what an administrator adds or lets in) | 200 MB kept a day for one account | `COPIES_PER_DAY`, `ADMIN_COPIES_PER_DAY`, `BYTES_PER_DAY` |
| Share links | 30 | | `SHARES_PER_DAY` |
| Help-wanted steps taken | 40 | | `TAKES_PER_DAY` |
| Notes on help-wanted steps | 60 | 2,000 characters each | `NOTES_PER_DAY` |
| Looking for oneself in the setup | 6 | three candidates | `FIND_ATTEMPTS_PER_DAY` |
| What an account adds about itself while it waits for an administrator to say who it is | 120 changes; 15 uploads, 75 MB of them | at most 30 homes and events and 8 pictures in all until it is linked; pictures only, no documents | `WAITING_LIMITS` (`core/waiting.ts`) |
| Codes asked for again while registering (by address) | 5 | | `MAX_RESENDS_PER_DAY` |
| Second-factor codes tried (by address) | 30 | 5 wrong ones end a sign-in | `MAX_CODES_PER_DAY` |
| Sign-in codes emailed to one address | 30 | 10 an hour; a right password only | `SIGN_IN_MAILS_PER_HOUR` |
| Passwords chosen with one emailed invitation | 6 | | `CODES_PER_DAY` |
| Changes of one's email address asked for | 5 | five tries a code, half an hour | `ADDRESS_ASKS_PER_DAY` |
| Invites an administrator's assistant makes | 10 | | `ASSISTANT_INVITES_PER_DAY` |
| Invitations one administrator sends by email, those sent again included | 20 | | `INVITATIONS_PER_DAY` |
| Invitations one address is sent, by all administrators together | 3 | 8 in thirty days | `INVITATIONS_PER_ADDRESS`, `INVITATIONS_PER_ADDRESS_IN_30_DAYS` |

Not by the day: 50 suggestions waiting (`MAX_PENDING_PER_USER`), 10 proposed help-wanted steps waiting, 10 personal
access tokens, 200 entries and 100 pictures in My story.

**What makes everyone read the record again.** Each running copy of the API keeps the record in memory and reads all of
it again when `fh.tree_version` has moved, so whatever a member can repeat that moves it is among the numbers above:
changes to one's own page and the square of a picture (100), changes to others' pages that apply at once, as a parent's
do (20), agreeing to one (200), and copies of cited pages (once a run and at most once a minute, for at most 30 pages).
What waits for somebody moves nothing. A change that applies at once moves it only when it changes something the copies
keep: work, a milestone, About and the sources of a field are read with the page that shows them (`Plan.movesRecord`,
`db/sync.ts`; `test/reloads.test.ts` holds it to what a load reads).

## Built data (what the data build writes; the input of the database import)

Produced by `tools/build.ts` in `<workspace>/site/data/` (and `api-data/`). The static site reads these files
as they are. On AWS nothing reads them at run time: `scripts/import-workspace.ts` loads them into the database
(`docs/database.md`), and the API serves the same shapes out of SQL. Below, `data/<name>.json` is the file
`site/data/<name>.json`:

The build stops, before it writes anything, at a person's `status` that is not one of the five below and at an id of a
person or a picture, or a chapter's slug, that has anything but letters, digits, `-` and `_` in it (at most 80). It
names the file, the entry by its place, and the offending word alone.

- `data/meta.json` — `{title, rootNames:[..], built, people, ancestors, generations, sources, media, branches:[{id,label,side,summary,open:[..],rejected:[{claim,why}],count}] }`
- `data/people.json` — array of full person records (see below)
- `data/sources.json` — `[{n,title,says,quote?,url,kind,checked,from,dead?,kept?,wb?}]`
  (`kept: 1` = a copy of the page is kept; `wb` = the address of the Internet Archive's capture). Only cited
  sources are listed: `n` names a source ("Source numbers"), never its position in the list, and numbers are
  missing between them
- `data/service.json`, `data/visit.json` — military service by war, and places to see in person
  (optional: the API and the app work without them; shapes under "Service, places to see and saved copies")
- `data/actions.json` — the help-wanted list (optional; "Help wanted")
- `data/walls.json` — a file for every end of line (optional; "Where the trail stops"); `meta.walls` = `{total, open}`
- `api-data/copies.json` — **API only** (never part of the static site; the import stores it as rows of `fh.source_file`):
  `{ "<source n>": {file?, text?, pdf?, wayback?} }`, each an object key in the archive bucket:
  `sources/<file>`, or `cache/<branch>/<file>.txt` for page text a researcher saved by hand
- `data/media.json` — `[{id,file:"p/abc.jpg",w,h,people:[ids],kind,caption,year?,credit?,page_url?,rights?,hidden?,avatarFor?,avatar?}]`
- `data/stories.json` — `[{slug,was?:[slugs],order,branch,side,kicker,title,dek,hero,people:[ids],body:[blocks]}]` (the build's
  blocks are `{t:"h"|"p"|"fig"|"q"|"people"}`; the import converts them to typed blocks and to one markdown document: "Chapters as one markdown document";
  a citation is `[^n]` in a block's words or `src: [n]` on the block, `n` the source's number)
- `media/<name>.jpg` in the data bucket — the files named by `media[].file` / `avatar` (key = `media/` + basename),
  uploaded by `scripts/publish-data.ts`. A name is `^[a-z0-9][a-z0-9_-]{0,63}\.jpg$` (`core/media-name.ts`, one rule for the
  build, the API, the image function, the local server and the upload script); the build refuses a picture file it cannot
  serve, naming it. An address under `/photos` is always a page of the app, since a picture's id may have a dot

Person record (all optional except id/name/parents/spouses/src):
`{id,name,sex:"M"|"F"|"U",side:"p"|"m"|"r",group,status:"confirmed"|"probable"|"lead"|"rejected"|"unknown",
years,rel,gen:number|null,parents:[ids],leadParents?:[ids],possible?:number,spouses:[{id,m?}],
src:[n],aka?:[..],prefix?,suffix?,living?:1,minor?:1,isNew?:1,born?:{d,p},died?:{d,p},buried?:{p,u,plot?},lived?,evidence?,
summary?,bio?:[html paragraphs using only <b>/<i>/<em>],narrative?:markdown (summary and bio as one document),timeline?:[{d,t,s:[n]}],wall?,changes?,
relVia?,media?:[mediaIds],photo?:"p/a….jpg"}`

The `bio` paragraphs and `wall` are cleaned before they are stored, and the browser does not rest on that:
it lets `<b>`, `<i>`, `<em>` and `<strong>` through with nothing in them but their name, and shows anything
else as text (`web/src/inline.ts`, which the blocks of a story use too).

**Light index** (what lists, search, fan chart and pedigree use): the same record without
`narrative,bio,timeline,src,evidence,summary,wall,changes,media,buried,lived,aka` but with
`aka` kept as a single lowercase search string `q` (name + aka + birth/death places) and
`bp` (birth place) and `nsrc` (source count). Children are derived from `parents`.

**Approved changes**: an approved suggestion may carry a `patch`: `{op:"set", personId, fields:{…}}`,
`{op:"addPerson", person:{…}}`, `{op:"addSource", source:{…}, personIds:[..]}` or `{op:"note", personId, text}`.
On approval the patch becomes real row changes in the database, in the same transaction as the decision, with
a change-log entry for each record (before and after) that an administrator can take back. There is no
read-time overlay. Every person or source an approved suggestion changed or created carries `overlay: true`,
and a note's text is appended to `changes`. A later import leaves such a record alone until the research itself
changes it. To bring what was approved back to the research, export the tables
(`npx tsx scripts/db-export.ts --to <private dir>`: `suggestion`, `attachment` and `change_log` among them).

## HTTP API (JSON; errors are `{error:"code", message:"…"}`)

Public (no session): everything under `/api/auth/*` except logout, `GET /api/health`, and outside `/api` the share
links `GET /s/<token>` and `/s/<token>/image` ("Share links").
Everything else requires a session. `(admin)` requires the admins group.

Auth
- `POST /api/auth/register` `{email,givenName,familyName,birthSurname?,inviteCode,password?}` → `{next:"confirm"}`: needs an
  unused invite an administrator made (or a group invite with a place left); creates the user and the account of
  the invite's person, or an unlinked account for a group invite (details and errors under "Routes: registration
  and sign-in")
- `POST /api/auth/invitation` `{code}` and `POST /api/auth/join` `{code,password}`: an invitation the site emailed ("Invitations the site emails")
- `POST /api/auth/new-password-link` `{link,password}`: a new password with an administrator's help ("Two-factor sign-in")
- `POST /api/auth/password` `{current,password}` (signed in) → `{ok:true}`; `400 wrong_password | weak_password`; the holder is told by email
- `POST /api/auth/app/setup` `{current?}` → `{secret, account, issuer, canEmail}` and `POST /api/auth/app/verify` `{code, emailBackup?}` → `{ok:true, mfa}`; `POST /api/auth/second-step` `{choice:"email", current?}` → `{ok:true, mfa:"email"}` (signed in, also before "Is this you?" is settled): where the codes of one's sign-in come from ("How somebody signs in from now on")
- `POST /api/auth/address` `{email, current}` → `{ok:true}`, `POST /api/auth/address/confirm` `{code}` → `{ok:true, email}` (signed in) and `POST /api/auth/address-back` `{link}` (public): another email address ("Changing the address")
- `POST /api/auth/confirm` `{email,code,password}` → `{ok:true}`: the emailed code proves the mailbox, `password` becomes the password
- `POST /api/auth/resend` `{email}` → `{ok:true}`
- `POST /api/auth/login` `{email,password}` → checks the password and answers with the next step; sets only
  `fh_mfa`, never a session: `{next:"password"}` (the password was a temporary one from the user pool: choose a new
  one with `POST /api/auth/new-password` `{password}`), `{next:"code", factor:"totp"|"email", sentTo?, canEmail}` or
  `{next:"setup", factors:["totp"]}` (only where codes cannot be emailed); `429 too_many_codes`, `502 no_code` ("Two-factor sign-in")
- `GET /api/auth/mfa` → the same answer again for the sign-in this browser has waiting (`404 no_signin`)
- `POST /api/auth/mfa/code` `{code}` → `{user}` and the session cookies; `400 invalid_code`
- `POST /api/auth/mfa/email` → "use an emailed code instead" (only when `canEmail`): sends it, `{next:"code", factor:"email", sentTo}`
- `POST /api/auth/mfa/setup/totp` → `{secret, account, issuer}`: the authenticator key (base32), in this response body only
- `POST /api/auth/mfa/setup/verify` `{code}` → `{user}` and the session cookies (or `{next:"signin"}` / a further step)
- `POST /api/auth/refresh` → resets `fh_id`, `{user}` (401 if no/invalid refresh cookie)
- `POST /api/auth/logout` → clears cookies, revokes refresh token (a revoke that did not go through is in the log as
  `revoke_failed`, with the error's name; the cookies are cleared all the same). Needs `X-FH` but no valid session: it must
  work when `fh_id` has already expired (otherwise the 30-day refresh cookie would survive a logout). Its answer has
  `Clear-Site-Data: "cache"`, as have the answer to the caller's own "Sign out everywhere" and the `401` that tells a
  browser which had a session that it is over (and the `403` `unlinked` or `identity_required`): the browser throws away its copies of the site's answers. Not
  `"storage"`: a pending registration and an invite code being entered are in there. (Chrome, Edge, Firefox from 138 and
  Safari from 17 do it. A picture itself comes from the storage bucket, another origin, which this does not reach: it
  stays in the browser's cache, for at most two hours, at an address that says nothing and that the site no longer gives.)
- `POST /api/auth/forgot` `{email}` → `{ok:true}` always, after the same calls to Cognito and the same 1.5 seconds
  (or a whole number of times that) whether the address has an account or not. No second code goes to an address within
  5 minutes of the last (which still works), nor more than 10 a day, 4 of them asked for from one network address
  (`core/reset-codes.ts`); the answer and its time are the same then too; `POST /api/auth/reset`
  `{email,code,password}`: Cognito's limit on attempts answers `400 invalid_code` like any wrong code, since only an
  address with an account has one
- `GET /api/auth/next` → `{next: "/oauth/authorize?…" | "/oauth/connections" | null}`: where the person was headed
  before they had to sign in (the `fh_next` cookie, read once and cleared). The app calls it after a
  successful sign-in (and when it lands on `/login` with a session that is still good) and navigates there
  only if it is a same-origin path that is exactly `/oauth/authorize` (plus query) or `/oauth/connections`.
- `GET /api/me` → `{user:{sub,email,givenName,familyName,birthSurname,personId,linkStatus,settled,setup,unlinked?,isAdmin,researchConsent,researchConsentAt}}`
  (`linkStatus`: `"none"` for an account no administrator has linked to a person, `"pending"` when the member
  found themselves and no administrator has confirmed it, `"confirmed"` otherwise; `settled`: the member has
  answered "Is this you?" with yes, and until then only `GET /api/me` and `/api/setup/*` answer)
- `PATCH /api/me` `{givenName?,familyName?,birthSurname?,researchConsent?:boolean}` → `{user}` (`researchConsent` = "you may research my branch of the family", **false by default**, stored on the account with the time it was last changed, or the time the member answered "Not now" to the setup's research question; it opens the branch only while the link is confirmed, see "Research scope and consent". Who an account is in the tree is not the member's to set here: `personId` answers `410 link_by_admin`)
- `POST /api/me/sign-out-everywhere` `{assistants?: boolean}` → `{ok:true}` and the session cookies cleared: ends every browser session of the account on every device, this one included, and (unless `assistants` is `false`) every connected assistant and personal token. See "Signing out everywhere" below
- `GET /api/me/start`, `PUT /api/me/start`, `GET /api/me/family`, `GET /api/me/story` and its writes: under "The member pages" and "Routes: a member's own story"
- `GET /api/me/tokens` → `[{id,label,admin,created,lastUsed,expires}]`; `POST /api/me/tokens` `{label, admin?}` → `{id,label,admin,token}` (shown once; the account is told by email); `PATCH /api/me/tokens/{id}` `{admin?: boolean, changes?: boolean}`; `DELETE /api/me/tokens/{id}`. `admin`: the administrator right of this one token ("Change sets, and what an assistant may do")
- `GET /api/me/connections` → `[{id, name, host, connectedAt, lastUsedAt, admin, to}]`: the assistants (OAuth apps) the
  account has connected, newest first, exactly what the server-rendered Connected apps page
  (`/oauth/connections`) lists. `id` is the authorization's id (not a secret); `name` what the app calls
  itself (unverified; `null` without one); `host` the site that identifies it (an app known by a client
  metadata document), `null` for one that registered itself; `to` where it sends people, the one fact about an app that
  registered itself ("Who an app says it is" below): `{host, kind, assistant, recorded}`; `connectedAt` when the account allowed it
  (an authorization given before this was kept reads as the time of its oldest live token);
  `lastUsedAt` the last use of the authorization, `null` if none was recorded: it is kept on the refresh
  token and carried when the app renews its access, so it outlives the access token that was used. The
  name and site are kept with the authorization when it is allowed, so an app known by a metadata document
  is still named after the cached copy of its document has lapsed (one made before this was kept is named
  by reading the document again, once, for its signed-in owner). Leftovers are ended, not listed: an
  authorization that was never used and never renewed, is older than an access token lasts (an hour), and
  was followed by a newer one from the same app (the same client id; for an app that registers itself anew
  each time, the same name and redirect URIs). This is checked when the list is read and when an app
  completes a new connection. One that was ever used or renewed is never removed this way. Never a token, a
  client id or a client secret. `DELETE /api/me/connections/{id}` → `{ok: true}` disconnects it as the
  page's Remove does: every token of that authorization stops working at once. An id that is not one of
  the caller's own authorizations is `404 not_found`. `PATCH /api/me/connections/{id}` `{admin?: boolean, changes?: boolean}` gives this
  one assistant the administrator right or takes it away, without connecting it again. The usual CSRF rule of `/api` writes applies.

Tree
- `GET /api/meta` → meta, its `branches` without `summary`, `open` and `rejected`: no page reads them and they are
  most of its size. The assistant tools (`list_branches`) read them from the record. With `rev`, `as`,
  `you: PersonView | null` (the member's own person), `roots: PersonView[]` (the people at the centre: `gen` 0, else
  everyone on the root line; at most 50) and `anyLeads` (whether anyone in the record has a possible parent).
- `GET /api/index` → `{etag, people:[light…]}` (send `ETag`; honour `If-None-Match` → 304). No page asks for it
  any more; it answers for one more release, for tabs opened before that, as do `/api/media` and `/api/places/homes`.
- **Lists read in parts.** A Lambda answers at most 6 MB (after gzip and base64), so no list that grows with the
  family is fetched whole. `GET /api/index?part=N` → `{etag, rev, part, parts, total, people}`: the whole list cut,
  in its order, into parts of at most 1,000 people (`src/core/parts.ts`). `GET /api/media?part=N` is the same with
  `media` (1,000 pictures a part) and `GET /api/media/tags?part=N` with `tags` (500 pictures a part, in the
  pictures' id order). `etag` and `rev` name the record every part was cut from, `rev` being its version number,
  which only goes up; `total` counts the whole list; parts are counted from 0 and an empty list is one empty part.
  Each part has its own `ETag` header, `"k<contract>-<etag>-<index|media|tags>-<part>"` (the contract number rises
  when the shape or the cut of a part changes), with `Cache-Control: private, no-cache`; `If-None-Match` → 304.
  `rev=<number>` with `part` says the newest record the asker has seen: an instance holding an older one reads the
  record again before answering. A `part` or `rev` that is not a whole number is `400 bad_request`, a part past the
  last `404 not_found`. Without `part` the three routes answer as above, whole.
  A reader asks for part 0, then the rest, and joins them in order; a part from another record (or one that is gone)
  means that something was written in between, and the reading starts again.
- **People a few at a time** (`src/core/viewer.ts`, `src/routes/people.ts`): what a page needs instead of everyone.
  - `PersonView`: the light record without `q` and `nsrc`, and with
    - `slug`: the word of their address, exactly what the browser builds from the whole index (`nav-core.ts`);
    - `children: [id]`, all of them by proven links, in the record's order; `leadChildren?: [id]`, those who name them
      only as a possible parent; `stepChildren?: [id]`, those their page lists as stepchildren;
    - what they are to the person looking, in place of the stored `rel`, `gen` and `side`: `rel`, the words of
      `/api/tree/relative` with a capital ("Possible …" included), `""` for someone not connected and for that person
      themselves; `gen`, on that person's direct line **only** (possible parents counted; they 0, ancestors 1 and up,
      descendants −1 and down); `side`, as `/api/tree/relative` gives it or `null`; `ahn?`, the Ahnentafel number of a
      direct ancestor through proven links (1 for the person themselves); `proven?: false`, when the link holds only
      through a possible parent.
  - `as=<person>`, on every route here and on `/api/search`, `/api/people/{id}` and `/api/relationship`: whose view it
    is, by id or address. Default: the member's own person, else the first root. Anyone in the record may be looked
    from; anyone else is `404 not_found`, as their page is. The answer's `as` is the id used (`null` in a record with
    neither).
  - `rev` in an answer is the record's version number, and `rev=<number>` in a request works as it does with `part`,
    here and on those three routes and `/api/meta` (`400 bad_request` when it is not a whole number).
  - The three routes below send `ETag: "k<contract>-<etag>-<which answer>-<as>"` with `Cache-Control: private,
    no-cache`; `If-None-Match` → 304. The contract number (`VIEW_SHAPE`) rises when a field changes.
  - No list of people is let past about 850 kB of JSON, whatever the limit allows.
  - People, fields and links an administrator has hidden are not in the record these read, so they are in no answer.
  - `GET /api/people?ids=<word>,<word>` → `{rev, as, people: [PersonView], found: {"<word>": id}, missing: [word]}`.
    1 to 100 words (else `400 bad_request`), each an id or the word of an address; `people` has each person once, in
    the order first asked for; a word that names nobody, whatever it looks like, is in `missing`.
  - `GET /api/people/{id}/ancestors?leads=1&after=&limit=` → `{rev, as, person, summary: {ancestors, generations,
    leads, earliest}, total, ancestors: [{id, gen, ahn, lead?}], people: [PersonView], next}`. The person's direct
    ancestors in Ahnentafel order: through proven links, or with `leads=1` with a possible parent standing where a
    proven one is missing (`lead: true` for whoever is reached only so). `gen` and `ahn` in `ancestors` count from
    `person`; `people` are the same ones, one for one, as `as` sees them. `summary` is what Home and the Tree say,
    the same with and without leads: proven ancestors not themselves graded a lead or rejected, their generations,
    how many more leads would add, and the earliest year of birth among the proven (0: none known). `limit` is 400
    unless said, at most 1,000; a page may be shorter. `next` is the `after` of the next page (an id), `null` on the
    last; an `after` that is not one of them is `400 bad_request`. `{id}` may be the word of an address. The code is
    the browser's (`web/src/ancestry.ts`).
  - `GET /api/home` → `{rev, as, person: PersonView, numbers, people: [PersonView], truncated, line: [number]}`.
    `numbers`: `summary` above with `living` (relatives by blood or marriage who are living) and `pictures` (gallery
    pictures that name the person or a relative). `people`: the person, six generations of ancestors through proven
    links, then four of descendants with each one's partners, nearest first, at most 1,000 (`truncated: true` when
    cut). `line`: the Ahnentafel numbers of every confirmed ancestor, at most 5,000, for counting those beyond the
    ones drawn. In a record with nobody to start from, `person` and `numbers` are `null` and the lists empty.
- `GET /api/people/{id}` → `{person, sources:[…sources cited by the person and their timeline], media:[…media records with url],
  service:[…service entries shown on this profile], visit:[…places to see that relate to this person],
  actions:[{id,title,kind,value,question,cost,time,who,status}…open help-wanted actions that would settle this person]}`.
  `{id}` may be the word of the person's address (here and on `/ancestors` only). With `rev`, `as`, `cast:
  [PersonView]` and `tie`. `cast` is the person themselves, then everyone the page's Family part names: parents
  (possible and adoptive ones too), step-parents and the parent each married, brothers and sisters (half and step),
  husbands, wives and partners, children (possible ones too), the children's other parents, stepchildren; and
  everyone in `tie`. `tie` is how the person is tied to `as`, as the page draws it, `null` when no link is on record:
  `{of: "ancestor"|"descendant"|"other", shared: [id], arms: [[{id, by?: "child"|"married"|"step", unproven?}]], wed?}`
  (`web/src/kinship.ts`, `Tie`).
- `GET /api/search?q=&within=<personId>&relation=ancestors|descendants|both&group=&status=&side=&photo=1&ancestorsOnly=1&order=gen|name|born&limit=&offset=`
  → `{total, rev, as, people:[PersonView]}`. `q` matches every word against name, also-known-as names
  (birth and married surnames) and places, accent-insensitive. `within`+`relation` restricts to a sub-tree.
  `side`, `ancestorsOnly` and the `gen` order count from the signed-in member, or from `as`: their father's or mother's side
  (as `/api/tree/relative` gives it), their direct ancestors (possible parents counted), and their direct line
  nearest first, then everyone else by birth year and name. For a member whose person is not in the record they
  count from the root children (the stored `side` and `gen`).
- `GET /api/tree?root=<id>&up=<n≤12>&down=<n≤6>` → `{root, people:[light… each with depth], truncated}`: `up` generations of ancestors and `down` of descendants; `depth` is signed generations from the root (ancestors positive, descendants negative). Lead-only parents are included when `leads=1`.
- `GET /api/relationship?a=<id>&b=<id>` → `{label, inverse, path:[ids], rev, as, tie, people:[PersonView]}` (what a is to b,
  and b to a). `tie` draws it (as above, counted from b) and `people` are a, b and everyone in `tie` and `path`. A
  link that holds only through a possible parent has `label: null` with its words in `possible` ("possible
  great-grandfather") and a `tie`; no link at all is `label: null` and `tie: null`.
- `GET /api/sources?q=&kind=&opened=1&limit=&offset=` → `{total, sources:[… each with citedBy:[{id,name,slug}] (max 8; `slug`: the word of their address) and citedCount], saved, linkOnly}`
  (`saved` / `linkOnly` count the whole record, not the search: sources with a copy kept, and sources with a link but no copy).
  Wherever the API returns a source it carries `copy: ["text","file","pdf","wayback"]` (the kinds that can be opened; absent when none).
- `GET /api/sources/{n}/copy?kind=file|text|pdf|wayback` → `302` to a five-minute presigned link into the archive bucket
  (`404 not_found` unknown source, `404 no_copy` no copy of that kind, `400 bad_request` any other kind)
- `GET /api/service` → service by war; `GET /api/visit` → places to see (both `404 not_found` while the published data predates them;
  empty lists in a record that grew on the site: one with no `meta.built`, which only an import writes, `web/src/grown.ts`)
  - `GET /api/visit?ids=` or `?people=` → `{rev, as, total, entries: [VisitEntry], cast: [PersonView]}`: only the places of
    these ids, in the order asked, or the six that concern any of these people the most (`web/src/visit-rank.ts`, the
    rule for a story that names no place itself). At most 200 ids, else `400 bad_request`; `cast` is everyone they
    concern; more in `total` than in `entries` says the answer was cut short by its size (about 850 kB).
  - **A page at a time.** With any of `order`, `limit`, `offset`, `q`, `rg`, `person`, `rel`, `first` or `graves` (and
    neither `ids` nor `people`): `{rev, as, total, offset, …}` with an `ETag`, `q` at most 200 characters. `limit` is
    24 unless said, at most 200; a page may be shorter (about 850 kB with its people). The filters: `q`, words that
    each have to be in the title, keeper, town, region or country, accents aside; `rg`, one region; `person`, what
    concerns them (`404 not_found` as their page); `rel`, the kinds shown (`names,unit,context`). `cast=0` leaves
    `cast` empty, for a picker that names nobody.
    - As a search: `{…, entries, cast}`, in the record's order, or with `first=` (at most 200 ids) those concerning
      most of those people first.
    - `order=page`, the page "Places to visit": `entries` in its order (near home first, what names an ancestor before
      context; then region by region; then what no region names: `web/src/visit-list.ts`, which the page uses too),
      with `all`, `counts: {names, unit, context}` (of every place that answers, whichever kinds are shown),
      `regions`, `unplaced`, `buried` (people in the burial grounds), `sections: [{key, places, grounds, buried}]`
      (`key`: a region's id, `~near` or `~else`; grounds are counted only while "names" is shown) and `stories`
      (by place, the chapters it belongs to). With `offset=0`, when the burial grounds name no more than 400 people,
      `graves` holds them all and `cast` their people too.
    - `graves=<section key>`: `{total, offset, graves}`, the burial grounds of one section, 40 unless `limit` says.
      Their people go by the ids and names the record of places has.
- `GET /api/media` → `[media with url]`; `GET /api/media/file/{name}` → 302 to a presigned URL
  (`Cache-Control: private, max-age=3000`; sign with a time bucket so the URL is stable for ~1 h).
  In JSON responses every media record carries `url` = `/api/media/file/<basename>` and people
  carry `photo` rewritten the same way. `GET /api/media/{id}` and the tag routes are under
  "Picture tags by selection" in "The member pages".
- **Pictures, namesakes and places** (`src/core/pictures.ts`, `src/core/lookup.ts`): what a page asks of the whole
  record a little at a time. `as`, `rev` and `PersonView` are as under "People a few at a time", and so is the `ETag`
  with its `304`. Nothing hidden or removed is in any of them, to anyone.
  - `GET /api/pictures?person=&line=ancestors&leads=&kind=&q=&first=&all=&ids=&order=profile&around=&offset=&limit=`
    → `{rev, as, total, offset, inRecord, pictures: [Media & {tags: [{personId, region, label, order}]}], cast:
    [PersonView]}`. The pictures of `GET /api/media` (approved ones only: one that waits is in neither, for anyone),
    chosen and ordered by the pages' own code (`web/src/photo-kinds.ts`), in the record's order unless said.
    `tags` are those of `/api/media/tags`; `cast` is everyone named in the pictures sent. `total` counts the whole
    list asked for, `inRecord` every picture there is.
    - Which list: with no `person` the gallery, which leaves out the pictures marked `hidden`; with `person` (id or
      address) those they are in or whose portrait was cut from them, the `hidden` ones too.
    - `line=ancestors`: of the gallery, those naming a direct ancestor of `as` (`leads=1`: possible parents counted);
      ignored with `person`. `kind=portrait|group|paper|other`: the page's kinds.
    - `order=profile` (with `person`): their profile picture first, then by year, undated ones last.
    - `q`: every word must be in the caption, the names of the people, the place or the year, accents aside (the
      story editor's picture search). `first=<person ids>`: pictures naming more of them come first.
    - `all=1`: the `hidden` ones are listed too, and `q` reads the id, the caption and the names (the admin pages'
      search).
    - `ids=`: these pictures only, in the order asked, `hidden` ones too; an id the list does not have is left out.
      At most 200.
    - `around=<picture id>`: with no `offset`, the page that holds it (pages of `limit` from the start; a page cut
      short by its size starts at the picture instead). The picture is listed even when it is `hidden`, so send
      `around` again with each further `offset`. `404 not_found` when the list does not have it.
    - `limit` is 60 unless said, at most 200. A page may be shorter: pictures and their people stop at about
      850 kB. The next page starts at `offset + pictures.length`.
    - `400 bad_request` for a value that cannot be read; `404 not_found` for an unknown `person`.
  - `GET /api/namesakes?name=&limit=&exclude=<ids>` → `{rev, as, people: [PersonView], whole: [id], also:
    {id: name}, cast: [PersonView]}`: who is already in the record by that name (`web/src/person-match.ts`,
    `sameName`: the same first word and last word of the name; case, accents, titles and nicknames aside), whether it
    is their own name or another they go by (the record's "also known as" and the names recorded on their page: a
    married name, a spelling), or the name they were born with where only the parts of their name say it (`birthName`:
    the name at birth where it is known whole, else the first name and the surname at birth). Whole names first, and in each half those of that very name before those who also go
    by it, then the index's order. `whole` are those whose whole name, or whole other name, is the one typed; `also`
    is the other name that matched, for those whose own does not match as well; `cast` the parents of those listed.
    Other names that are hidden match nobody, here and in the check behind `409 namesake_exists`, and a name at birth is
    hidden with them. `limit` is 5 unless said, at most 20; `exclude` at most 100 ids,
    left out before the limit. A name of one word matches nobody.
  - `GET /api/places/known?q=&cc=&rg=&limit=` → `{rev, countries: [[cc, n]], places: [{name, cc, rg}]}`: the places
    the record uses (birthplaces, dated homes, the ends and stops of journeys), as the place field reads them
    (`web/src/place-known.ts`). `countries` is every country of them, the most used first, whatever is asked.
    `places` are those whose town holds `q` (accents aside), in the country `cc` and region `rg` when given: the
    town typed first, then by town. `limit` is 20 unless said, at most 300.
  - `POST /api/places/near` `{lat, lon, year?, limit?}` → `{rev, places: [{name, lat, lon}]}`: the places of dated homes and
    of the ends and stops of journeys that have coordinates, within 31 km of the position, nearest first
    (`web/src/place-near.ts`); a name that reads as a street address is never one of them. `year` (optional) only
    chooses between several names of one spot: the one used nearest to it. `limit` is 3 unless said, at most 10.
    `400 bad_request` without a readable position. The picture forms ask it about a photo that says where it was taken
    ("Taken near …?"): they send the position rounded to two decimals, about a kilometre, and measure again from the
    exact one, which stays in the browser; within 30 km the place is offered. It only reads, and is a `POST` so that the
    position travels in the body: an address is kept in logs and in a browser's history. Nothing logs a body.
- **A family through the years** (`src/core/family.ts`, `src/routes/family.ts`): what "Places and times" draws, worked
  out by the page's own code (`web/src/family-time.ts`, which the read-only build runs over its files:
  `web/src/family-local.ts`). `as`, `rev`, `PersonView`, the `ETag` and its `304` are as under "People a few at a time";
  the present year is part of the tag. The family is `as`, their direct ancestors by proven links, everyone descended
  from any of those, and the husbands and wives of them all (whatever `leads` says); in a record with nobody to start
  from, everyone. Who is alive in a year and where they were are the rules of `/api/times`, except that someone marked
  living with no birth year counts in the present year, and nobody unproven is placed. Nothing hidden or removed is
  named by any of them, nor counted.
  - `GET /api/family/places` → `{rev, as, now, lives, first, undated, groups, born, present, then, events, names, kin, cast}`:
    the numbers of every year at once and no name, so that a page moves through the years without asking again.
    - `groups: [[cc, rg, basis, census, flags, changes]]`: people told apart only by their modern country and region
      (`""` when not known), what places them there (`basis` 0 their birthplace, 1 a dated home, 2 a census, whose year is
      `census`) and `flags` (1 the birthplace is a guess, 2 no death on record). `changes` is `[year, change, years
      later, change, …]`: the sum up to a year is how many there were in it.
    - `born: [[cc, rg, [year, how many, years later, how many, …]]]`: where those born in a year were in it.
      `present: [[cc, rg, basis, census, flags, n]]`: the living with no birth year on record, in `now` only.
    - `now` is the present year, `lives` how many are placed in time, `first` the earliest birth among them (or null),
      `undated` how many have no birth year.
    - `then: {names: [text], at: [[cc, rg, [from this year, index into names or -1, …]]]}`: what a birthplace was called,
      by the birth nearest the year within twenty years. `names` as in `/api/places/births`.
    - `events: [[year, births, marriages, moves, journeys, deaths, how many of the journeys are unproven leads]]`.
    - `kin: [id]` (in `cast`): who served in a war beside a parent, a child, a brother or a sister, where the records of
      that war name more than one side.
  - `GET /api/family/homes` → `{rev, as, total, living, placed, homes: [[key, cc, rg, place, now, past, from, to]]}`: every
    place they are known to have lived (`web/src/places-lived.ts` says what counts), for the globe's backdrop: how many
    living relatives are there now, how many others lived there, and the years on record of those. `key` is
    `x:<longitude>,<latitude>`, or `r:CC/RG` where the record names only a region or a country (a region the map has no
    point for goes with its country: `web/src/map-places.ts`). `living` counts the family's living and `placed` those a
    home on record places now. At most 4,000 places, the most lived in; `total` counts them all.
  - `GET /api/family/journeys` → `{rev, as, total, journeys: [{id, title, from, to, via, depart, arrive, means, vessel,
    grade, who, n}]}`: the journeys of `/api/journeys` that one of them made, in the same order, with who went as words:
    `who` is the first traveller's name and `n` how many there were. `via` has the stops with coordinates only.
  - `GET /api/family/people?place=<CC/RG,…>&year=&offset=&limit=` → `{rev, as, total, offset, here: [{id, basis, year?, town?,
    end?, assumed?}], cast: [PersonView]}`: who was at those places (up to 100, `US/OH`, or `DE/` for those known only to be in
    the country) in that year; by a dated home first, then by a census, then by birth, the oldest first in each.
    With `home=<key>` instead, who has lived at one place of `/api/family/homes`: `here: [{id, now?: true, from?, to?}]`,
    the first six of those there now, the first six of the others, then the rest of each. 40 a page, and no more.
  - `GET /api/family/events?from=&to=&not=journeys|family&leads=&offset=&limit=` → `{rev, as, spans: [{from, to, total,
    events}], cast}`: the family's own events of those years in order (births, marriages, moves, journeys, deaths:
    `web/src/timeline-data.ts`), 200 a page and no more. `not` leaves out the journeys or everything else; `leads=1` lets
    in the journeys that are unproven leads. With `spans=1870-1879,1880-1889&top=12` (up to 12 stretches, 24 of each) the
    few of each that are told first: the direct line, then journeys, marriages and moves, then deaths and births.
  - `400 bad_request` for a value that cannot be read. An answer stops at about 850 kB; the numbers of every year are about
    730 kB (140 kB compressed) for 45,000 relatives over seven centuries in 35 regions.
- `GET /api/stories` → list without `body`, each with `heroMedia` (the cover picture's media record, when it has
  one; without it `hero` is left out of the row too); `GET /api/stories/{slug}` → full story, with `rev`, `as` and `cast: [PersonView]` (the people it lists and
  its text links)
  (the text is one markdown document, `markdown`, with `format: 3`, `version` and `refs`; see "Chapters as one markdown document" under "The member pages")
- `POST /api/stories`, `PUT /api/stories/{slug}` (the site's editor; same section)
- `(admin) GET /api/admin/suggestions/{id}/story-diff` → what publishing a chapter draft would change (same section)
- `GET /api/places?scope=direct|all&from=&to=` → birthplace counts; `GET /api/places/births` → every birth as a
  nameless event, for the Places globe (both under "Birthplaces and the map")

Suggestions
- `POST /api/suggestions` `{personId?, kind:"correction"|"addition"|"new-person"|"photo"|"story"|"story-pitch"|"journey"|"fact"|"other", summary, details, proposed?:{…values for a person}, sources:[{title, url?, citation?, quote?}]}`
  (`story`, `journey` and `fact` may carry a draft: `story`, `journey`, `fact`; see their sections)
  — at least one source with a title and either a url or a citation is **required** (400 otherwise),
  except for a `story-pitch` and a new version of a chapter (see "Chapters as one markdown document").
  → `{suggestion}` with `status:"pending"`.
- `GET /api/suggestions?mine=1` → the caller's suggestions with status and admin note
- `(admin) GET /api/admin/suggestions?status=pending|approved|rejected`
- `(admin) POST /api/admin/suggestions/{id}/decision` `{decision:"approve"|"reject", note?, patch?}`
  — approve with a `patch` changes the rows of the record in the same transaction (and writes the change log);
  approve without one just records the decision. A chapter draft, a journey, a structured record or a picture
  tag is published by its approval as it stands (`story?`, `journey?`, `fact?` carry an edited version).
- `(admin) GET /api/admin/invites` → `{canEmail, invites:[{id, kind:"person"|"group", personId, personName, label, status:"unused"|"used"|"expired"|"revoked"|"open"|"full", expiresAt, created, createdBy, usedBy, usedAt, revokedAt, viaAssistant, maxUses?, uses?, joined?:[{accountId, email, at, confirmed, personId, personName, unconfirmed?: true, claimPersonId, claimPersonName}]}]}` (never a code; `unconfirmed`: they said so themselves, and no administrator has confirmed it); `POST /api/admin/invites` `{personId, label?, expiresDays:number (required, 1 to 30)}` → `{invite}` with its `code`, the one time it is shown (`400 invalid_person` unless the person is in the record, living and not a child; `409 has_account` when the person has an account; a missing or out-of-range `expiresDays` and any other key are `400 invalid_input`); `POST /api/admin/invites` `{kind:"group", label, expiresDays (1 to 30), maxUses? (1 to 50, default 10)}` makes a group invite; `DELETE /api/admin/invites/{id}` revokes an unused person invite (`409 invite_used`) or a group invite (at any time; again is a no-op)
- `(admin) GET /api/admin/users` → `[{sub,email,name,birthSurname,status,isAdmin,created,personId,linkStatus,researchConsent,researchConsentAt}]`; `POST /api/admin/users/{sub}/admin` `{isAdmin:boolean}`; `POST /api/admin/users/{sub}/disable` `{disabled:boolean}`; the list also carries `mfa` (`"totp"|"email"|"totp+email"|null`), `mfaSetAt`, `mfaResetAt`
- `(admin) POST /api/admin/users/{sub}/mfa-reset` `{assistants?}` → `{ok:true, sent}`: "Help them sign in again". Removes the account's second factors, signs it out everywhere and emails its holder what to do (`sent`: whether that email went out): where codes are emailed they become the second factor and the email has a link for a new password, otherwise the next sign-in is enrolment; logged as `mfa_reset {target, by}` and stamped on the profile (`mfaResetAt`, `mfaResetBy`). `assistants` (default `true`): their assistants and personal tokens end too, and the email says which it was. `502 no_code`: Cognito would not take codes by email, and nothing was changed. Not on one's own account (`400 cannot_change_self`).
- `(admin) POST /api/admin/users/{sub}/sign-out` `{assistants?: boolean}` → `{ok:true}`: the same for a member, who is told by email. Not on one's own account (`400 cannot_change_self`: the account page does that).
- `(admin) POST /api/admin/users/{sub}/link` `{set:"<personId>"}` → `{ok:true, personId, linkStatus:"confirmed"}`: says who the
  account is in the tree (any account, the admin's own included; `400 invalid_person` unless living and not a child,
  `409 person_taken` when that person has another account). `{unlink:true}` removes the link (the account becomes
  unlinked and its research consent is switched off); `{confirm:true}` confirms a link the member found for
  themselves. `409 no_link` when there is nothing to decide. `POST /api/admin/users/{sub}/admin` `{isAdmin}` changes
  the user pool's `admins` group (`409 last_admin` for the last one). The full list of administrators' routes is
  under "Routes: administrators".

Help wanted and attachments (details under "Help wanted")
- `GET /api/actions` → `{updated, resources, actions:[… each with state]}`; `GET /api/actions/{id}` → `{action, resource, notes, reports}`
- `POST /api/actions/{id}/take`, `/release` → `{action}`; `POST /api/actions/{id}/notes` `{text}` → `{note}`;
  `POST /api/actions/{id}/report` `{answers:[…], details?, personId?, sources:[…], attachments?:[upload ids]}` → `{suggestion, action}`
- `POST /api/actions` (propose) → `{proposal}`; `GET /api/actions/proposals` → the caller's own proposals
- `(admin) GET /api/admin/actions/proposals?status=pending|approved|declined`; `POST /api/admin/actions/proposals/{id}/decision`
  `{decision:"approve"|"decline", note?, action?:{…wording fields}}`; `POST /api/admin/actions/{id}/status` `{status:"done"|"set aside"|"open", note?}`;
  `PATCH /api/admin/actions/{id}` `{fields:{…}|null}`
- `POST /api/uploads` `{name, type, size}` → `{upload:{id, url, method:"PUT", headers, name, type, size, expiresIn}}`;
  `GET /api/uploads/{id}/file` → `302` to a five-minute presigned download
- `POST /api/suggestions` also takes `attachments:[upload ids]`; suggestions carry `attachments:[{id,name,type,size}]` and,
  for a report, `actionId`, `actionTitle`, `answers:[{item,answer}]`, `reportNotes`

Where the trail stops (details under that heading)
- `GET /api/walls?verdict=&branch=&open=1&stale=1&q=&limit=&offset=` → `{built, counts, total, walls:[brief…]}`;
  `GET /api/walls/{personId}` → `{wall, reports, actions, searches}`; `POST /api/walls/{personId}/recheck`
  `{item?, outcome?, result, details?, sources:[…], attachments?}` → `{suggestion}`. The list is at most 1,000 a
  request: the app reads on by `offset` until `total`, up to 20,000, and the page says when it stops short.
- `GET /api/people/{id}/searches` → `{ready, searches}`; `POST /api/people/{id}/searches` `{where, terms, result, url?, date?, coverage?, questions?, note?}`
  → `{applied: true, search, before}`; `DELETE /api/searches/{id}` → `{removed: "all" | "mine"}` ("Searched before")
- `GET /api/people/{id}/profile` and `POST /api/people/{id}/profile/changes`: a page as its editor reads it, and a change
  to it ("Edit profile", below). `GET /api/people/{id}` also carries `about` and `fieldSources` (same section).
- `GET /api/people/{id}` also carries `wall` (brief, or null); `GET /api/actions/{id}` also carries `walls:[{id,name,verdict}]`

MCP and OAuth (same Lambda, same domain; details under "API implementation notes → MCP and OAuth", user guide in `docs/mcp.md`)
- `POST /mcp` — MCP Streamable HTTP, stateless, JSON responses (never SSE), one JSON-RPC message per request
  (no batches). MCP revision `2026-07-28` (per-request `_meta`, `server/discover`) and, for clients that open
  with `initialize`, `2025-11-25`, `2025-06-18`, `2025-03-26`. `GET`/`DELETE /mcp` → 405 with `Allow: POST`.
  Authentication is `Authorization: Bearer` only (a personal token or an OAuth access token; the session
  cookie is never read). Without a valid token → `401` with
  `WWW-Authenticate: Bearer resource_metadata="https://<domain>/.well-known/oauth-protected-resource/mcp", scope="mcp"`
  (plus `error="invalid_token"` when a token was sent). An `Origin` header other than the site's → 403.
- `GET /.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` (RFC 9728; the
  same document, `resource` = `https://<domain>/mcp`), `GET /.well-known/oauth-authorization-server` (RFC 8414)
- `POST /oauth/register` (RFC 7591 dynamic client registration; public clients only, no secret is ever issued).
  A client may instead use an https **Client ID Metadata Document** URL as its `client_id` (what the current
  MCP authorization spec prefers; advertised as `client_id_metadata_document_supported`).
- `GET /oauth/authorize` — needs a site session; without one, redirect to `/login` with the validated request
  remembered (`fh_next` cookie, read through `GET /api/auth/next`); with one, show a small consent page ("Allow
  <client> to read the family record and send suggestions as <name>?") served by the Lambda;
  `POST /oauth/authorize` (the consent form) redirects to the client with `code` (Allow) or `error=access_denied` (Deny).
  PKCE with `S256` is mandatory. The browser is only ever redirected to a registered redirect URI or to `/login`,
  and before the person has approved the app, not to the redirect URI either ("Authorization responses" below).
- `POST /oauth/token` (authorization_code + PKCE S256, refresh_token; form-encoded), `POST /oauth/revoke` (RFC 7009)
- `GET /oauth/connections` — a Lambda-served page listing the apps the signed-in person has allowed, each
  with a "Remove access" button (`POST /oauth/connections`). The account page should link to it.
- Authorization codes 60 s and single use; access tokens 1 h; refresh tokens 60 days (rotating, reuse revokes
  the authorization); all stored as SHA-256 hashes with TTL. One scope: `mcp`.

MCP tools (results are compact JSON in a text block, repeated as `structuredContent` from 2025-06-18 on; every
person carries the profile URL `<siteOrigin>/people/<id>` (a clean address by id, which never changes when a name is corrected; the app shows the person's readable `/people/<slug>` once the page opens); stories, ends of line and help-wanted steps are `/stories/<slug>`, `/trail/<id>` and `/help/<id>`; every list is capped and says `truncated: true` when cut)
- `search_people {query?, within?, relation?, limit?, offset?}` (20 by default, 50 at most; `query` or `within` required)
- `get_person {id}` — full profile as the snapshot holds it, with family (names and URLs), cited sources and research scope
- `get_ancestors {id, generations?}` (default 4, max 12; ancestors reached only through a lead carry
  `possibleLine: true`) / `get_descendants {id, generations?}` (default 3, max 6); 200 people at most
- `find_relationship {a, b}`
- `list_branches {branch?}` (summaries shortened in the overview) / `get_story {slug?}` (no slug: the list; with
  one: `markdown`, `version` and what the text points at; `sources: [{n, cite: "[^n]", title, url?, says?, cited}]`, `cited`
  0 for those in `generalSources`) / `search_sources {query, kind?, limit?, offset?}`
- `list_open_questions {branch?}` — brick walls and next records to pull (overview, or one branch in full)
- `birthplaces {scope?, from?, to?}` — the counts of `GET /api/places`
- `list_service {war?, person?, grade?, limit?, offset?}` / `list_places_to_see {region?, kind?, relevance?, nearHome?, person?, limit?, offset?}`
  — the In uniform and Places to see pages (grades and relevance marks included; `region` adds that region's graves)
- `list_actions {kind?, value?, status?, branch?, person?, assistantCanDoIt?, limit?, offset?}` / `get_action {id}` /
  `take_action {id, release?}` / `report_action {id, personId?, answers?, details?, sources, attachments?, scans?}` — see "Help wanted"
- `list_walls {verdict?, branch?, openOnly?, stale?, query?, limit?, offset?}` / `get_wall {id}` /
  `report_recheck {id, item?, outcome?, result, details?, sources, scans?}` — see "Where the trail stops"
- `report_search {personId, where, terms, result, url?, date?, coverage?, questions?, note?}` — see "Searched before"
- `list_weak_points {id, limit?, offset?}` — see "What is weakest on a page"
- `get_research_scope {personId}` / `list_open_branches {}` — see "Research scope and consent"
- `get_person_for_update {id, sections?, full?}` — the pieces of a page as `ProfileEditService.get` gives them, with their
  ids, sources, what a change does for this caller, and the changes waiting; about 15 kB, shortened when longer
- `get_guidelines {}` — the house rules in under 500 words (`mcp/guidelines.ts`)
- `get_help {topic?}` — how a call is written, by topic (`mcp/help.ts`: `{topic, text}`, or `{topics: {name: about}}` without one). The descriptions,
  the schemas and `instructions` are read on every connection and are held to a budget (`test/mcp-help.test.ts`); tables, formats, the guide to
  stories and examples are topics. A tool's `help` names its topic, and `asCalled` (`mcp/args.ts`) adds it to every refusal but those in
  `NOT_THE_CALL` (a closed branch, a limit, a call sent twice, …), where the call itself was well written
- `update_person {personId, summary, sources?, changes?, records?, dry_run?, request_id?}` — a set of `ProfileOp`s without `was`
  (`submitSet(…, {via: "mcp", asAdmin?, dryRun?})`), and structured records (`fact` suggestions) in the same set. A
  `life-edit` names only what changes. `picture-add` names the file by its web address, and a record may have
  `scans` ("Files an assistant names by their web address"). Not offered: the `paragraph-…` ops. A refusal is a tool result with
  `isError: true` carrying the service's code and message (`branch_closed` with the full explanation; `invalid_set` with
  each fault by its index and how to correct it)
- `add_person {name | given, middle, surname, …, relation: {personId, relation, …}, sources, notTheSameAs?, dry_run?, request_id?}` — `addPerson`; a
  namesake on record who may be the same by their year of birth (within ten years, or one of the two not known) is answered with
  `candidates` and nothing is sent, until the call names them in `notTheSameAs`
- for a connection with `assistantAdmin` only: `list_review_queue`, `get_review_set`, `decide_review`, `list_accounts`,
  `link_account`, `set_account_disabled`, `list_invites`, `create_invite`, `revoke_invite` — see "Change sets, and what an
  assistant may do"
- **Every change through an assistant cites a source** (`core/cited.ts`; the owner's rule of 28 Dec 2026). It is held in the core and
  not in the tools: `profileEdits.submit`, `submitSet` and `addPerson` (`cite`) and `suggestions.create` (`assistantSources`), for
  `via: "mcp"` alone, with `asAdmin` or without, whether the change waits or applies. `docs/mcp.md`, "Every change says where it comes
  from", has the rule and the kinds as a member reads them.
  - A piece of a set takes nothing from the set's `sources`: it has its own, or points at one (`{ref}`, resolved by `mcp/sources.ts`). `400
    source_required` otherwise, `400 mark_required` for a text that marks nothing of what it adds. What a change states is `STATES`, one answer for every kind of change; what a tool sends is `sourced` of
    its definition (`mcp/shared.ts`), and `test/mcp-sourced.test.ts` fails for a writing tool without one.
  - A `SourceRef` or a suggestion's source sent this way has `says` and `read` (`record | image | transcription | index`; `fh.source.read_as`
    once it is in the record, as `record | image | transcript | index-entry`) besides what every source has, `file`, `told` (the day) and
    `tradition` where they apply, and `check`. None of these is read from anybody who types on the site.
  - `told` is a family statement ("Told by …"): whose and when are the server's. `400 told_before_their_time` when somebody it is about died
    before the member was born (or was born more than 110 years before them) and it is not marked `tradition`.
  - `check: {address: "opened" | "not-checked", why?, quote?: "found" | "not-found"}` is what `core/source-checks.ts` saw: all the addresses of a
    call at once within 5 s, at most 8 a call and `COPIES_PER_DAY` (30, `ADMIN_COPIES_PER_DAY` 300) a day, each noted as `web-file-fetched` in the
    change log first. Nothing is kept of the page (the saved copy is made when the source joins the record). What was seen is
    remembered for a day in the table of what expires, under hashes. An address with the first and last name of somebody living is
    not asked for.
  - `change.cited` / `proposed.cited`, worked out by the server: `ceiling` (`probable | lead`: the most its sources carry; a grade above it is lowered to
    it, a line of a life starts at it), `replaces: [{what, has, sources, rival?}]` (what the record has on a source; `400 why_needed` without a
    `note`; a name and the dates and places of birth and death stay as rival values with their sources), `uncited` (how passages without a mark
    begin). Served to whoever reviews the piece, as `cited` of a change to a page and in `after` of any other piece.
  - Refusals of the tools have `structuredContent.refused: {code, argument?, message}`; the log has the code alone. `request_id` (`mcp/once.ts`) is
    kept for a day as hashes, with the ids of what was sent.
- `pitch_story {pitch, why, people?, draws_on?, opening?, related_story?}` / `list_story_pitches {}` /
  `propose_story {title, markdown, summary, sources, pitchId?, …}` / `update_story {slug, version, summary,
  markdown | edits:[{old_text, new_text}], title?, sources?: [{ref?, title, url?, citation?, quote?}], pictures?: [{ref, url, caption, page, credit, …}], …}` — story ideas and stories as one markdown document; each write
  waits for an administrator
- `list_journeys {…}` / `get_journey {id}` / `propose_journey {journey, summary, sources, set_id?, scans?}` — journeys; each
  proposal is a suggestion an administrator decides
- `list_my_suggestions {}` — sets with what became of each piece, and single suggestions
  Server `instructions` tell the client: this is a private family record; cite source numbers; never
  present leads as proven; suggestions need sources and are reviewed; check research scope first; where the help is;
  for living people and children use published obituaries, public records and what the family supplies, and
  never submit street addresses, phone numbers or material from people-search or social-media sites.

## Module boundaries inside `services/api/src`

- `http.ts` — `HttpReq {method, path, query, headers (lower-case keys), cookies, body}` /
  `HttpRes {status, headers?, cookies?: string[], body?, bytes?}` (`bytes`: a binary body); adapters for API Gateway v2 events and
  for a local Node server.
- `core/copies.ts` — saved copies of sources: which archive paths are acceptable (`sources/<one file>`,
  `cache/<branch>/<one file>.txt`, `web/<one file>`), and
  how each is delivered (type and `Content-Disposition` from the stored file's extension). No AWS imports.
- `core/web-copies.ts` — the site's own copies of the pages its sources cite: which sources want one, a run
  that fetches what is due, the administrator's list and "try again". `core/web-page.ts` — what a fetched file
  is, its readable text, and why it is not kept. `copyHandler.ts` is the function that runs it.
- `ports.ts` — interfaces: `AuthProvider` (createUser, confirm, resend, deleteUser, login, newPassword, the
  second-factor steps, refresh, revoke, forgot, reset, getUser, updateUser, listUsers, setAdmin, setDisabled),
  `KV` (get, put with optional ttl and `ifNotExists`, delete, query by partition/prefix, queryIndex, atomic
  `consume`: for what expires by itself only), `BlobStore`
  (presign; `presign` takes the response `contentType`, `contentDisposition` and
  `cacheControl` to sign into the link, defaulting to those of an image; `presignUpload` gives a `PUT`
  link with the content type and exact length signed in; `head`; `copy`; removal of every version),
  `ImageProcessor`. Two blob stores reach the routes:
  `deps.blobs` (the data bucket) and `deps.archive` (the archive bucket; optional).
  Implementations: `aws/` (Cognito, DynamoDB, S3, Lambda), `disk/` (a self-hosted site: a folder and SQLite) and `memory/`
  (in-process; used by tests and the local dev server). No file of `disk/`, `memory/`, `identity/` or `core/` imports `aws/`.
- `identity/` — the site's own identity provider, behind the same `AuthProvider`: `provider.ts` (all the rules), `store.ts` (where its
  accounts are: `memory/auth-store.ts` or `disk/auth-store.ts`), `passwords.ts` (scrypt), `keys.ts` (what its tokens are signed with).
- `core/site-shell.ts` — headers, paths and pages of the site, for CloudFront (`infra/lib/site.ts`) and the self-hosted server alike;
  `core/limits.ts` — the limits per address and how long files are kept, for the firewall and the buckets and for it alike.
- `db/` — the database of record: `pg.ts` (Aurora DSQL through `pg`, an IAM token per connection) and `pglite.ts`
  (PostgreSQL in process, for tests and the local dev server) behind one `Db` interface; `migrate.ts` (the
  migration runner); `sync.ts` (a plan of row changes, cut into transactions under DSQL's limits, with the
  change log); `records.ts`, `people-writer.ts`, `tree-store.ts` (a person record ↔ rows; loading the record);
  `importer.ts`, `structured.ts`, `seed.ts` (the import of a workspace and the generic seeds); `journey-writer.ts`,
  `story-writer.ts`, `tag-writer.ts`, `facts.ts` (journeys, chapters, picture tags, the structured records);
  `export.ts` (the nightly export).
- `core/tree.ts` — pure functions over the record in memory: build index, search, ancestors, descendants,
  subtree, relationship, everyone relative to one person. No AWS imports. Must stay fast at 50,000 people
  (precomputed child map and search strings; no per-request full scans beyond a linear filter).
- `core/snapshot.ts` — the record as the API serves it, loaded from SQL and kept in memory until the one-row
  tree version changes. `core/suggestions.ts`, `core/invites.ts`, `core/profile.ts` (accounts),
  `core/session.ts` (cookies, CSRF, token verify port), `core/setup.ts` (first sign-in, "Is this you?") with `core/joining.ts`, `core/joined.ts` and `core/join.ts` (somebody who adds themselves through a relative) and `core/own-details.ts` (what they say of themselves, on their page),
  `core/story.ts` and `core/images.ts` (a member's own story and pictures), `core/admin.ts` and
  `core/fact-admin.ts` (what an administrator does directly), `core/removed.ts`, `core/unseen.ts` and `core/hidden-changes.ts` with
  `db/hidden.ts` (what hiding covers, and removing for good), `core/life.ts`, `core/times.ts`,
  `core/journeys.ts`, `core/facts.ts`, `core/blocks.ts`, `core/tags.ts` with `core/tag-people.ts` (someone not in the tree yet, named in a picture), `core/relative.ts` (the member pages).
- `core/actions.ts` (the help-wanted list's live state, notes, reports through `suggestions.create`, proposals,
  the admin's controls), `core/walls.ts` (the list of ends of line, one wall with its re-check reports, filing a
  re-check through `suggestions.create`), `core/uploads.ts` (attachments) with `core/web-files.ts` and `core/public-address.ts` (files fetched for an assistant), `core/shares.ts` with `core/share-tags.ts` (share links; the tags are written by the same code at deploy), `core/rate.ts` (per-person daily allowances).
- `routes/*.ts` — the HTTP routes above. `mcp/` — MCP JSON-RPC + tools. `oauth/` — OAuth server + token service.
- `handler.ts` — the api Lambda's entry (routes by path); `imageHandler.ts` — the image function;
  `exportHandler.ts` — the nightly export. There are no Cognito triggers.
- `disk/serve.ts` — `npm run serve`: a self-hosted site.
- `local.ts` — `npm run dev` (`npm run dev:empty`: a record with nobody in it, and one administrator made as the Cognito console makes one): a Node HTTP server on :8787 that serves `web/` in api mode and the API
  with the memory implementations and a PGlite database, migrated, seeded from `db/seed/` and filled by the real
  import from `<workspace>/site/data` (plus `<workspace>/api-data/copies.json` and the research's journeys and
  structured files); images from `<workspace>/site/p` and saved source copies from
  `<workspace>/archive/sources` (the copy redirect points at `/local-archive/sources/<file>`, served with
  the same type and disposition as in production plus `Content-Security-Policy: sandbox`), with a seeded
  admin account and an invite (each for one person of the record) printed at start; sign-in codes are printed too. This is how the whole thing is tested without AWS.

## Browser app (`web/`)

Strict TypeScript in `web/src`, bundled by esbuild (`web/build.ts`, `npm run build:web`) into ES modules:
`web/dist/main.js` and chunks loaded on demand. `web/index.html` loads `dist/main.js`; nothing is loaded from
another host. `js/config.js` sets `window.FH = {mode:"static"|"api", title?, geo?}`
(written by whoever serves the app: the CDK deployment, the local dev server, or `tools/assemble-site.ts`).
- `src/store.ts` — data access with one async interface for both modes:
  `meta()`, `index()`, `person(id)` (→ `{person, sources, media, service, visit}`), `search(params)`, `tree(root,up,down)`,
  `stories()`, `story(slug)`, `sources(params)` (→ `{total, sources, saved, linkOnly}`), `media()`, `places(params)`, `births()` (the birth
  events for the Places globe, fetched once), `geo(name)` (a bundled geometry file, or null), `service()` and `visit()`
  (null when the data predates them), `actions()` and `action(id)` (the help-wanted list; in static mode every action is open),
  `copyHref(n, kind)` (where a saved copy opens; `''` in static mode), plus in api mode `takeAction`, `releaseAction`, `noteAction`,
  `reportAction`, `proposeAction`, `myProposals`, `upload(file)` (asks for an upload, then PUTs the file to storage: the only request
  the app makes to another host), `uploadHref(id)`, `me()`, auth calls,
  `suggest()`, `mySuggestions()`, admin calls, tokens. Static mode reads `data/*.json` once and
  answers from memory; api mode calls the routes above (with `X-FH: 1`, refresh-and-retry on 401). In both modes also
  `people(words, as)`, `home(as)` and `ancestors(id, {leads, after, limit, as})`, the three routes of "People a few at
  a time" (the static build answers them from its files, `src/local-people.ts`), `namesakes(name, {limit, exclude, as})`
  and `knownPlaces({q, cc, rg, limit})` (`GET /api/namesakes` and `GET /api/places/known`; a name of one word is nobody's
  and is not asked about), and in the read-only build `everyone()`: everyone and the pictures together. A request the gateway turned away (`429` with no `error` word: the throttle is one for the
  whole site) is sent again up to five times, 0.3 s later and then twice as long each time (`src/retry.ts`); the
  API's own `429` is shown at once. A `503` with no `error` word (the function at its `apiMaxConcurrency`) is asked again
  the same way for a `GET` that was refused within 3 s; one that took longer may be an answer that never came. So is the web firewall's (`X-FH-Blocked`), as "wait a few minutes": asking again
  within seconds cannot help. `rev=<newest seen>` goes with `/api/meta`, `/api/search`, `/api/relationship`, a
  profile and the routes about people.
- **What is left behind** (api mode). Signing out, and a session found ended, take everything the app wrote into the
  browser's storage away except what `src/kept-keys.ts` lists as harmless (interface choices, a pending registration, the
  address a visit was heading for), and load `/login` as a new page: nothing drawn or held before is in it, and the page
  left behind is emptied first, since the browser may keep it for Back. A story with unsaved changes asks before the
  sign-out; where the session was ended from elsewhere the draft is gone, and the sign-in page does not say so. A sign-out
  that could not reach the server says that the member is still signed in. A `403` `unlinked` or `identity_required`
  while the page holds the record (an administrator unlinked the account) does the same and loads `/setup`. A renewal of the
  session that failed for the network's or the server's sake ends nothing.
- **What is loaded, and when** (api mode). Opening the site asks for `/api/me`, `/api/meta` and `/api/stories` and no
  more. `meta` brings the member's own person and the roots (`you`, `roots`), whose ids are `st.ROOTS`. Everyone else
  comes when a page needs them (`src/people-cache.ts`; the rules, without the page, in `src/people-core.ts`):
  - `A.need(ids or address words, as?)` resolves when those people are in `st.P`, their children's ids in `st.KIDS`,
    and `A.rel` and `A.side` know them as `as` sees them (default: whom the page looks from). It asks
    `GET /api/people?ids=` for what is missing or out of date, at most 100 words and 4,000 characters of them a
    request, four requests at once; calls made in the same microtask go out together, and nobody already on their way
    is asked for twice. Before it, `st.P[id]` being undefined means only that nobody asked; after it, `A.absent(id)`
    is true when the server said there is nobody of that name.
  - The store shows every answer with a `rev` to `A.learn`, which keeps the people in it (`people`, `cast`, `you`,
    `roots`) and how they are tied (`tie`). What someone is to whoever is looking (`rel`, `gen`, `side`, `ahn`) is kept
    by `as` and never on the person in `st.P`, so the Tree page's lens (`A.lookFrom`) cannot leak into another page.
    `A.leadKids` and `A.stepKids` give the ids of `leadChildren` and `stepChildren`.
  - No page reads everyone. The read-only build holds everyone and every picture from the start (`st.index`, `st.P`,
    `st.media`, `st.M`; `A.hasEveryone()` is true only there).
  - Places and times (`src/times.ts`, `src/timeline.ts`; what it asks is `src/family-api.ts`) opens with the numbers of
    every year (`GET /api/family/places`), the journeys and the places lived in, beside the service records, the shared
    timeline and the record of wars. The slider, Play, the wars and the eras then ask for nothing: any year is read out of
    the numbers (`src/family-table.ts`).
    - The names at a place are asked for when it is opened, 40 at a time with "Show the next 40" under them, with the
      loading indicator in that place's own box. While the year moves with a place open, the names of the year before
      stay, dimmed, and the year's own are asked for a quarter of a second after it rests (not while playing). The names
      on a mark of the globe are asked for when its card is opened.
    - The timeline draws an era at once from the counts of its years. The lines of its open decades are asked for in one
      request when the year has come to rest in the era (or a second after it was entered, while Play goes on); "Show all" reads the decade 200 at a time.
    - Who served in a war is asked for when "See who fought for whom" is pressed. The lines about close relatives on
      opposite sides need only the few in `kin`.
  - The journeys, "Where the trail stops", "Help wanted" and My suggestions hold only who they draw: each asks with
    `A.need` for the people its own data names (travellers, ends of line, whom a step concerns, whom a suggestion
    names) before it draws. The list of journeys is narrowed, searched and paged by the API (`GET
    /api/journeys?family=1&q=&limit=&offset=`): 100 rows, then "Show the next …" under them; the headings by decade
    and the century buttons count the whole list, and pressing a century further down reads on to it. The read-only
    build works the same answer out from its files (`src/journey-list.ts`) and shows every row.
    Whom a suggestion names is one function for every page that draws one, the administrators' too
    (`src/suggestion-people.ts`, `peopleNamed`); what a story draft among them shows is `needDrafts` of `src/stories.ts`. The
    page of a journey asks for the pictures of its places to see as a story does (`needDrawing`, below).
  - The setup's picture and life steps are drawn by My story's code (`src/story.ts`), which asks for what they need.
  - The router waits before it calls a page for the people its address
    names (which is how a slug is resolved: until its person is held a slug passes through as it is, and a link to
    someone not held is `/people/<id>`). A page opened meanwhile is the one that is drawn (`src/page-turn.ts`).
  - The Tree pages (`src/tree.ts`; what they ask for and how the pages of a line are joined is `src/tree-line.ts`) ask
    for the people they draw and no one else, as the person whose tree it is sees them (`as=<that person>`):
    - The shortcuts at the top: the member's husbands and wives, parents and children, and the trees looked at before.
      The search beside them words and orders its matches as the person whose tree it is sees them (`as`).
    - Canopy: `GET /api/people/{id}/ancestors` (`leads=1` while leads are shown). The chart is drawn from the first 400,
      with the rings of every generation there will be. When there are more, a line at the foot of the chart says how
      many of how many are shown and that the rest are being fetched; they are read 1,000 at a time and put in
      together, in one further drawing. The chosen person, their card, the keyboard's place, the zoom and the page's scroll
      stay as they are, the wedge the reader is on stays where it is on the screen, and nothing is laid out again
      while a finger is on the chart or it is gliding. The list under the chart shows only whole generations until then.
      If the rest cannot be fetched the line says so and offers "Try again". When the record changed between two pages
      (another `rev`) the line is read again from the start, at most three times. The number of ancestors and generations in the
      sentence above the chart, and of leads beside the switch, are the answer's `summary`; whether there are leads at
      all is `anyLeads` of `/api/meta`.
    - Pedigree: the nearest 30 ancestors of whoever is at the top, which is the four generations a box can look for,
      so a change of width asks for nothing. Moved down to an ancestor, the trail back up comes from the line of the
      person whose tree it is, read only as far as that ancestor, and not at all for someone who is not one.
    - The read-only build reads the whole line from its files before the first drawing.
  - Home (`src/views.ts`) asks for `GET /api/home` and nothing else of the record. The numbers are the answer's. The tree
    is grown from its people: the confirmed line is walked over them (`confirmedAncestors`; in a record that grew on the site,
    where everyone stands on somebody's word, whoever is graded `probable` is on it too, and in any record somebody who added themselves and waits to be confirmed, marked: `sureOf`), six generations at most, and
    the Ahnentafel numbers in `line` beyond those are only counted, at the twig they lead to ("12 more confirmed ancestors
    beyond"). Only where the answer says it is `truncated` are more descendants asked for, a generation at a time. The
    read-only build answers the same from its files.
  - People and Sources read their lists a page of 100 at a time (`GET /api/search`, `GET /api/sources`), and the rows are
    the answer's own. The number of people comes from `meta`. A source's "Files and what it is cited for" asks for the
    people its links name when it is opened, and so does a source on a person's page.
  - A person's page (`p-<id>`, and `edit-<id>`, which is the same page in edit mode) asks for `GET /api/people/{id}`, whose
    `cast` and `tie` hold everyone in its Family part and in the tree of how they are related, and then, only for whoever
    is not held by then, `/api/people?ids=`: the possible parents of a child, those a link of the record names beside the
    family (`/links`), those its service entries, its other ties and the records of enslaved people name, the first four
    who travelled on each journey of the life, and the people a life story links to or has a card of. "Your line" beside a child is `A.descentFrom(child)`, from the child's own `ahn` and `gen`. With leads
    shown, the Ahnentafel number of someone who is an ancestor only if a lead holds is read from the list the Tree draws
    (`/ancestors?leads=1`), as far as it is needed. Entering edit mode also asks for the record's countries
    (`placesReady`), for the other end of each family link, waiting ones included, and for everyone who travelled on the
    person's journeys; a save asks again before the page is drawn. The short list of journeys stands online only where the
    life over time could not be read, and then asks for that person's alone (`GET /api/journeys?person=`).
    The blocks other modules draw in it ask for their own people and pictures, so the page is not declared whole.
  - "Changes to your page" (`src/approvals.ts`) asks for the member's own children, whom they may answer for, before its first
    words are drawn, and before the cards are for whose page each change is and the people a changed life story links to.
  - The administrators' pages (`src/admin*.ts`) and the review of changes (`src/review.ts`) ask for the people and
    pictures their own data names (notices, cards, contributions, the change log, a record's relatives, a review's
    pieces and the links inside its texts) and draw once they are here (`src/admin-names.ts`): `A.need` as any member
    does, then `GET /api/admin/names` for whom that leaves out, so that an administrator sees someone hidden from
    members by name (the change log leads to their admin page). The invite side and family line of a parent come from
    the administrators' own person route, which gives what the record stores. A form's ids are looked up before it is
    saved.
    - An administrator linked to nobody has no member route. Everything they read comes from the administrators'
      routes: names, pictures (`/api/admin/pictures`), sources (`/api/admin/sources`) and a set of changes
      (`/api/admin/review/sets/{ref}`). They see no picture thumbnails, open no file of a source and have no suggestions of
      places from the record; a story draft in their queue lacks what only the member routes give.
    - Before a list or a review that holds stories as they were drafted is drawn, the people and pictures those name are
      asked for too (`needDrafts`; the first 20 of a long list, the others as each is drawn).
  - The Photos pages (`src/photos.ts`; how the pages of a list are held together is `src/picture-list.ts`) ask for
    pictures with `GET /api/pictures`, 60 at a time, and for nobody else than the people named in them, who come with them:
    - The grid shows what has been asked for and "Show more pictures (N left)", counted from `total`; the next pictures
      go in under those there. Going back to the page draws as many as it was left with, and asks for nothing while the
      record is the same.
    - A picture's own address asks for the page of the list that has it (`around=`). The viewer goes both ways through
      the whole list, round its ends too: four pictures before the end of what is held it asks for the next 60, and a
      reader who is there sooner sees the loading indicator over the picture, which stays.
    - Every further page is asked for with one picture that is held already. When that one is not where it was, or
      the list is not as long, the record has changed: the list is read again, and the viewer finds the picture it
      shows in it.
    - The pictures of a person's page (`v.personPictures`) are the first 12 of `order=profile`, with `total` for "All N
      pictures". Given the `media` of the person's own answer it keeps their room in the page until they are here.
    - A picture opened from another page (a story, a life, a journey) is asked about with `ids=`, together with those
      near it in the same list, for its marks and the people in it, unless the server has said already. Its names are
      drawn when those people are here. That answer also says whether it is a picture of the record, which has an
      address and can be tagged, or one that only its page holds (it waits for an administrator). What is known of each picture is
      kept for the visit in one place for every page (`src/picture-cache.ts`; `pictureOf(id)`, `pictureAbsent(id)` and
      `needPictures(ids)` of `src/photos-api.ts`): the photo pages, the stories, a journey and the administrators' pages ask
      for no picture another has learnt of. Requests made together go out together. A picture that came with a story
      (`refs.media`) says nothing of its marks: it is drawn as it is, and asked about when it is opened.
    - Who is in a picture is what the server says: someone hidden is in no answer. `GET /api/media/{id}`, read as each
      picture is shown, puts right marks that changed since the list was read.
  - Stories (`src/stories.ts`, the writing page `src/story-edit.ts` and its desk `src/story-desk.ts`, a review's
    before and after `src/story-review.ts`, a change to a life story `src/story-card.ts`, `src/story.ts` for My story)
    need people and pictures only by id:
    - One function lists what a text names (`src/story-named.ts`: the story's own people and cover, links and person
      cards, pictures, and the same in the older blocks). Everything is asked for before it is drawn
      (`src/story-needs.ts`, `needDrawing`): the people with `A.need`, with those on the cards of places and journeys,
      and the pictures from the story's own answer (`refs.media`) or `GET /api/pictures?ids=`, with whoever is in them
      (the viewer names them). Of the places to visit and the journeys only its own are read (`storiesApi.placesOf`,
      `journeysNamed`): those its cards name came with it (`refs.visits`, `refs.journeys`), or for a draft are asked for by
      id, and for a story that names no place `GET /api/visit?people=` picks them. The editor reads the places and
      journeys on the cards of the text by id (a pasted one when it is pasted), and its "Add a place" and "Add a
      journey" tools search the record as the writer types, 200 ms after the typing pauses, 40 at a time, showing only
      the answer to what is typed (`GET /api/visit?q=&first=` and `GET /api/journeys?q=&first=&match=words`, `first`
      the story's people, so that what concerns them is offered before anything is typed). A link is taken off only
      when `A.absent` says there is nobody by that id (online the server has already left out what may not be seen).
    - A caller that builds its HTML at once (a card of the review queue, a card or a pasted picture in the editor), or
      that did not ask first for a card's person, travellers or place picture (a life story on a person's page), gets a
      place, which is filled when what it shows has arrived.
    - The list of stories draws each cover from its row's `heroMedia` and asks for nothing.
    - Places to visit asks for `GET /api/visit?order=page&limit=24`. A record that fits in that answer is then laid
      out in the browser and its choices need nothing more. A larger one is read a page at a time: each section's
      heading says how many it has, "Show more places" puts the next in under what is there, the burial grounds of a
      section are asked for when it is opened, a changed choice asks for its first page, and a shared place further
      down is read up to. Where the names on a page are by id (`/people/<id>`) the link opens the same page. The
      read-only build draws it whole from `data/visit.json`.
    - The editor's picture chooser is `GET /api/pictures?q=&first=<the story's people>&limit=24`; "Pictures of the
      people in this story first" is said when the first of them names one.
    - My story asks for the member's own person, those in their pictures and those on their moves, and calls
      `placesReady()` before its forms.
  - Freshness: once an answer with a higher `rev` has been seen, people held from an older record still show and are
    asked for again at the next `A.need`.
    `A.reloadIndex()`, after a page's own change, reads `meta` and the chapters again and marks everything out of date. More than 5,000 people asked for a
    few at a time are not kept: opening another page lets go of those the page being left did not ask for.
  - Relationships (`src/start.ts`): while everyone is held they are worked out in the browser
    (`src/start-local.ts`), and otherwise put together from the server's short form: "your" goes after the last " of ",
    "Possible x" is "possibly your x", and the reader is "you". The words are the same either way
    (`services/api/test/web-words.test.ts`: every pair of the sample family and a slice of an invented one).
  - The controls many pages share work the same whether or not everyone is held, and ask for what they draw themselves:
    - The person dialog (`src/personfield.ts`) searches with `store.search`, seen as the page looks (`as`), and asks for
      the parents on the lines. A slow search shows the loading indicator in the list. While someone new is being
      named, `store.namesakes` is asked 0.15 s after the last key, and only an answer to the name as it stands is shown
      (`src/as-typed.ts`): those found stand under "Already in the tree?", with "Also known as …" for someone found by
      another name. Nothing is sent before that check has answered for the name as it stands: a press that comes sooner
      locks the dialog ("Looking in the tree…"), and when somebody is found the dialog shows them and waits for a second
      press; when the check fails it says so and sends nothing. `409 namesake_exists` opens the step that asks "Is it
      them?", whose people the dialog asks for by id: a caller's `send` hands on every candidate. `peopleReady(ids)`
      gives what has to be waited for before people can be drawn with their parents (null: nothing).
    - The place field (`src/placefield.ts`) asks `store.knownPlaces` for the countries once a visit and for the towns of
      a country and region as it is chosen; where one answer (300 places) does not hold them all, what is typed is asked
      for too. A page that does not hold everyone calls `placesReady()` when a form is about to be shown.
    - A proposed journey or fact (`src/propose.ts`) writes names: a page asks for `draftPeople(suggestion)` before it
      draws one. The dialogs that send them (`src/send-dialog.ts`) open at once and ask for their people and places.
  - `npm run dev` builds with `--dev`: a page that reads someone nobody asked for (or `st.index`, `st.media`) while only
    some people are held is named on the console, once, and in `window.fhMissed` (`src/dev-reads.ts`). The deployed
    bundle has none of it.
  - The read-only build holds everyone from the start: `A.need` resolves at once.
- Views: overview with fan chart, pedigree, people, person, places, in uniform (`#service`), places to see
  (`#visit`), help wanted (`#help`, `#help-<action id>`, and in api mode `#help-new`), stories, gallery, sources,
  where the trail stops (`#walls`, `#wall-<person id>`; `#research`, once "Open questions", leads there) (`src/views.ts`, `src/places.ts`, `src/service.ts`,
  `src/actions.ts`, `src/walls.ts`, and the newer member pages beside them).
- Header: the browsing pages (Overview, Pedigree, People, Places, In uniform, Places to see, Help wanted, Stories, Gallery)
  are a row that scrolls sideways when it must (a fade marks the cut edge; the current page is scrolled into
  view); everything else (Sources, Where the trail stops and, in api mode, Suggest a change, My
  suggestions, Admin, Account) is under a **More** menu button that never scrolls away (`aria-expanded`, arrow keys, Escape; marked
  when one of its pages is open). Addresses: see below. From 1260 px up the name,
  the row and the search box share one line; below that the row has a line of its own.
- **Addresses** (`src/nav-core.ts`, the table and the slugs, unit-tested in `nav.test.ts`; `src/nav.ts`, the only
  module that reads or changes the address bar). The router matches *route words* (`photos`, `p-<id>`,
  `tree-pedigree-<id>/<id>`, `account-signin`, `admin-changes?table=…`), the same in both modes:
  - **API mode** (the deployed site and the dev server, `FH.mode === "api"`): clean paths with the History API,
    no page reloads. A plain left click on a link of the app moves in place (a delegated handler; a click with a
    modifier key, a middle click, `target`, `download` or `rel="external"` is the browser's). The views still write
    `href="#route"`; a MutationObserver rewrites every such link to its path as soon as it is drawn (before
    paint), touching only words the route table knows, so `#main` (Skip to content) and `#src-<n>` (footnote
    jumps) stay anchors. Copy link and open in a new tab therefore give the clean address.
  - **Static mode** (the read-only build of `tools/assemble-site.ts`, opened from any folder or host): the route
    in the fragment, `#photos`, exactly as before. Its `index.html` carries the deployed site's
    Content-Security-Policy as a `<meta>` (`tools/lib/static-csp.ts`), so no script but the app's own files runs. A
    `<meta>` cannot say `frame-ancestors`; that, and the other security headers, are for whoever serves the folder.
  - The table (route ↔ path): `home` `/`; `people` `/people`; `p-<id>` `/people/<slug>`; `tree` `/tree`;
    `tree-<id>` `/tree/<slug>`; `tree-pedigree` `/tree/pedigree`; `tree-pedigree-<id>[/<ancestor>]`
    `/tree/pedigree/<slug>[/<slug>]`; `times` `/places` (`service` `/places/wars`, which lands on the wars);
    `journeys` `/journeys`; `journey-<id>` `/journeys/<id>`; `stories` `/stories`; `stories-places`
    `/stories/places`; `s-<slug>` `/stories/<slug>` (a story whose slug is `places`, `write` or `story`:
    `/stories/story/<slug>`); `stories-write[-<id>]` `/stories/write[/<id>]`; `stories-edit-<slug>`
    `/stories/<slug>/edit`; `photos` `/photos`; `photo-<id>`
    `/photos/<id>`; `photos-of-<id>` `/photos/of/<slug>`; `sources` `/sources`; `walls` `/trail`; `wall-<id>`
    `/trail/<id>`; `help` `/help`; `help-new` `/help/new`; `help-<id>` `/help/<id>`; `account[-<tab>]`
    `/account[/<tab>]`; `my-story[-<tab>]` `/my-story[/<tab>]`; `mine[-<tab>]` `/my-suggestions[/<tab>]`;
    `suggest` `/suggest`, `suggest-<tab>` `/suggest/<tab>`, `suggest-<person>` `/suggest/about/<slug>`; `setup`
    `/setup`; `admin` `/admin`, `admin-<page>` `/admin/<page>`, `admin-person-<id>` `/admin/people/<slug>`,
    `admin-changes?…` `/admin/changes?…`, `admin-sources?upload=…` `/admin/sources?upload=…`; `login` `/login`,
    `register` `/register`, `forgot` `/forgot-password`, `reset` `/reset-password`, `confirm` `/confirm`,
    `signin-code` `/login/code`, `signin-setup` `/login/setup`, `signin-password` `/login/password`. The old
    words (`places`, `gallery`, `visit`, `story-<slug>`, `research`) map to the page they always reached.
  - Reserved first segments, never app routes: `api`, `oauth`, `mcp`, `.well-known`, `dist`, `css`, `img`, `js`,
    `geo`, `data`, `p`, `invite`, `s` (share links; `/shared/<token>` is a page), and any last segment with a file extension. Invite links stay `/invite#<code>`
    (the code in the fragment, never sent to a server); `#register-<code>` keeps working.
  - **People's slugs**: the name and the year of birth, lower-case ASCII words joined by hyphens (accents folded,
    `ß` → `ss`, punctuation dropped): `abel-rowan-1915`; without a birth year on record (a death year alone does
    not count) just the name: `clara-linden`. Namesakes (the same slug), a slug that is a reserved word
    (`pedigree`, `of`, `about`, `new`, `write`, `places`, `story`, `wars`, `index`, `edit`) and a slug that is
    another person's id all get `-<tag>`, the tag being the id itself when it folds to at most 8 letters and
    digits, else 6 base-36 characters of its FNV-1a hash: so adding a person changes no one's address but a new
    namesake's pair (and the rare person whose slug is the new person's id). The server says each person's with
    the person (`slug`); the browser works them out itself only when it holds everyone. `/people/<id>` and the old `#p-<id>` always resolve and are replaced by the
    slug form. When a name or a year of birth is corrected the slug changes with it: a page that is open goes to the new
    address at once (no history step), and for the rest of the visit the old one leads there. A slug with a year that
    matches nobody (`abel-rowan-1915`, the year put right since) leads to the one person of that very name in the record,
    when there is just one. Any other that matches nobody (another name, or a pair of namesakes that split) shows "Not in
    the record" with a search box filled with the slug's words. Journeys and photos keep their ids; a story's
    slug follows its title, and a former one is replaced by the current ("The address of a story").
  - **Old addresses**: loading any old hash form (`/#photos`, `/#p-<id>`, `/#account-signin`) shows the page and
    replaces the address with the clean one (no extra history step), so links already sent keep working. Server
    links use the clean paths too (`/login`, `/forgot-password`, the OAuth sign-in redirect), and so do the URLs
    the MCP tools hand out (`/people/<id>`, `/stories/<slug>`, `/trail/<id>`, `/help/<id>`), built from the same
    table (`web/src/nav-core.ts`).
  - **Direct visits and refresh**: the CloudFront Function (above) and the dev server (`services/api/src/local.ts`)
    serve the app shell for every app path, with HTTP 200; a path that names no page shows the app's "Page not
    found" view (still 200). The deployed shell and the dev server's shell carry absolute asset addresses
    (`/css/site.css`, `/dist/main.js`: `infra/lib/site.ts` `absoluteAssets`); `web/index.html` and the static build
    keep relative ones. The bundle's own fetches of app files (`dist/version.json`, `geo/*`, `data/*`) go through
    `nav.asset()`, which knows the app's root in both modes; lazily loaded chunks resolve from `dist/main.js`.
  - **After signing in** the page a signed-out visit was heading for is opened, also when the first-sign-in setup
    or the one-off research question comes first (it is kept until they are over).
- In api mode also: sign in with a second factor, register (with an administrator's invite; the password is
  chosen when the emailed code is entered, in the same browser that registered), "choose a new password" for an
  account made in the user pool, the first-sign-in setup ("Is this you?", details, picture, life),
  forgot/reset password, account (names, birth surname, the person the account belongs to as an administrator
  linked it, research consent, MCP connection instructions and personal tokens), "Suggest a change" on every
  profile (sources required), "My suggestions", and admin pages (review queue with approve/reject and an optional
  patch editor, invites (one person each, an expiry of at most 30 days, the link copied again from the list while it works), users with who each account
  is in the tree, their second factor and "Help them sign in again", and the record, change-log and moderation pages).
- The shell must not contain family names. Title and root names come from `meta` after login.
  The static build (for the artifact) may inject the title into `<title>`.
- Must stay usable with 20,000+ people: list views render in pages or windows (never 20,000 DOM
  rows), search is debounced and in api mode can go to `/api/search`; the fan chart and pedigree
  ask only for the ancestors of the person whose tree it is ("What is loaded, and when").
- People search matches birth and married surnames; a "within the tree of …" control restricts to
  the ancestors, descendants or both of a chosen person.

## Scripts

- `scripts/deploy.ts` — builds the API bundles and the browser app, shows `cdk diff`, deploys after the word
  `deploy` is typed. Nothing in the configuration names an administrator: the first one is made afterwards.
- `scripts/db-migrate.ts` — applies `db/schema/*.sql` (once each), maps the database roles `fh_api`,
  `fh_export` and `fh_copier` to the roles of their Lambdas, then loads the generic seeds. `scripts/db-seed.ts` — the seeds alone
  (`db/seed/historical-events.json`, `db/seed/conflicts.json`).
- `scripts/import-workspace.ts` — loads a built workspace into the database (`<workspace>/site/data/*.json`,
  `api-data/copies.json`, and the research's `journeys.json` and `structured.json`): idempotent, `--dry-run`
  first. `scripts/db-verify-import.ts` — imports into a throw-away in-process database and checks that what
  comes back out of SQL is what went in.
- `scripts/publish-data.ts` — uploads the pictures `<workspace>/site/p/*` → `s3://<data bucket>/media/`; prints
  what changed. It publishes pictures only: the record goes into the database with the import. It and `sync-archive`
  leave out what was removed for good on the site (`scripts/lib/removed.ts`, `db/removed-files.ts`: the `removed`
  audit entries the import reads), and say how many; without an answer from the database they upload nothing
  (`--dry-run` goes on, with a warning).
- `scripts/sync-archive.ts` — `aws s3 sync <workspace>/archive s3://<archive bucket>/` (so the object key of
  a saved copy is its path inside `archive/`: `sources/<file>`), then each `<workspace>/research/<branch>/cache/*.txt`
  → `cache/<branch>/` (page text saved by hand; the first sync leaves `cache/` and `web/` alone, also with `--delete`). Run it
  after a data build: the import records which copies exist, the archive bucket holds them.
- `scripts/create-account.ts` — the operator's way to create an account in the user pool (optionally for a
  person, optionally an administrator): what the Cognito console does, with the deployment's guards.
  `scripts/db-bootstrap-admin.ts` — links the first administrator's account to their person in the database.
- `scripts/make-admin.ts <email> [--remove]` — adds the account with that email to the Cognito `admins`
  group (or removes it), and nothing else: the group is the source of truth, and the API reads it from the
  token. Refuses an account that does not exist or is not `CONFIRMED`, and refuses to remove the last admin.
- `scripts/db-export.ts` — runs the export by hand: invokes the export function, or with `--to <dir>` writes
  every table as NDJSON to a private folder (how approved suggestions and the change log come back to the research).
- For a self-hosted site, with `--config <site.conf>` and no AWS: `scripts/local-admin.ts` (the first administrator; a temporary password
  for somebody), `scripts/local-backup.ts` (makes, checks, restores and opens a backup), `scripts/local-keys.ts` (new keys), `scripts/local-import.ts` (brings a site over from AWS).
- Invites are made on the admin page only (`POST /api/admin/invites`); there is no invite script.
  All read `infra/config.json` and the stack outputs, use the configured profile, and check that its account is the configured one.

## Lambda environment and entry points (infra ↔ services contract)

| Function | Entry file (export `handler`) | Environment |
|---|---|---|
| api | `services/api/src/handler.ts` | `TABLE_NAME`, `DATA_BUCKET`, `ARCHIVE_BUCKET` (optional to the code: without it every saved copy answers `404 no_copy`), `DSQL_ENDPOINT`, `DSQL_DB_ROLE` (`fh_api`), `USER_POOL_ID`, `USER_POOL_CLIENT_ID`, `SITE_ORIGIN` (e.g. `https://family.example.org`), `SITE_TITLE`, `SITE_TAGLINE` (when set) and `SHARE_CARD` (`1` when the deployment has the link-preview card): what a share link says once its preview is over, `EMAIL_CODES` (`1` when the pool sends through SES: emailed sign-in codes are then offered), `IMAGE_FUNCTION` (the image function's name), `COPY_FUNCTION` (the copy function's name; without it nothing is asked for and cited pages wait for the schedule), `MEMBER_CHANGES` (`at-once`, the default, or `approve-first`), `EDGE_KEY` (what CloudFront sends in `x-fh-edge`: its word on a viewer's address is then believed; without it viewers count as the CloudFront address they came through) |
| image | `services/api/src/imageHandler.ts` | `DATA_BUCKET` |
| copy | `services/api/src/copyHandler.ts` | `DSQL_ENDPOINT`, `DSQL_DB_ROLE` (`fh_copier`), `ARCHIVE_BUCKET` |
| export | `services/api/src/exportHandler.ts` | `DSQL_ENDPOINT`, `DSQL_DB_ROLE` (`fh_export`), `EXPORT_BUCKET`, `EXPORT_PREFIX` |

No environment variable holds an email address or names an administrator, and there are no Cognito triggers:
the api Lambda creates the user itself at registration, in the same request that spends the invite in one
database transaction (`UPDATE … WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > now`).

DynamoDB keys (only what expires by itself): `SIGNIN#<sha256(handle)>`/`META` (ttl 15 min: a sign-in between the
password and the second factor: `{email, pending:{step, username, session, factors, sentTo?, via?}, wrong, secret?}`);
`PENDINGREG#…` (a registration waiting for its emailed code); `SIGNINHELP#…` (the hash of a link for a new password: three days); `APPSETUP#…` (an authenticator app being set up, by whoever proved they may: 15 minutes); `NEWADDRESS#…` (a change of address waiting for its code: half an hour); `ADDRESSBACK#…` (the hash of the link that undoes one: a week); `SESSIONSKEPT#…` (the sessions that outlived a change of address: a year); `IDFIND#…` (attempts at "find me in the tree"); `IDREQUEST#…` (a request to the administrators being stored);
`RATE#signin-<sha256(email)…>`/`code#<yyyy-mm-dd>` (the daily allowance of code attempts, and the other daily
allowances); `TOKEN#<sha256>`/`META` (ttl; `gsi1pk=USERTOK#<sub>`); `OAUTHCLIENT#<id>`/`META`
(ttl; `gsi1pk=OAUTHCLIENT`, `gsi1sk=<created>#<id>`); `OAUTHCODE#<sha256>`/`META` (ttl 60 s);
`OAUTHCODEUSED#<sha256>`/`META` (ttl 10 min; replay detection); `OAUTHCSRF#<sha256>`/`META` (ttl 10 min; one-time
form tokens of the consent and connected-apps pages); `OAUTHCIMD#<sha256(client_id URL)>`/`META` (ttl; cached
client metadata documents). Accounts, invites, suggestions, uploads, task state and the audit trail are rows
of the database (`docs/database.md`), not items here. Stack outputs: `SiteUrl`, `DistributionId`,
`SiteBucketName`, `DataBucketName`, `ArchiveBucketName`, `TableName`, `UserPoolId`, `UserPoolClientId`,
`EmailIdentity`, `EmailFrom`, `DbEndpoint`, `DbClusterId`, `DbClusterArn`, `ApiRoleArn`, `ExportRoleArn`,
`CopierRoleArn`, `ExportFunctionName`, `ImageFunctionName`, `CopyFunctionName`.

An invite, as the database holds it (`fh.invite`): it is looked up by the SHA-256 of its code (`code_hash`, the
key); `id` is the first 16 hex digits of that hash, which is what the admin pages and the logs use. The code itself
is kept beside it (`code`, migration 024) only for an invite whose link an administrator passes on by hand, and is
set to NULL when the invite is revoked; the code of an invite the site emailed is in that message alone. One invite is for one person (`person_id`, required) and admits one registration; a group invite
(`fh.group_invite`, migration 007) has a label and `max_uses` instead, and `fh.invite_use` records who joined
with it. Codes are normalized everywhere with `code.toUpperCase().replace(/[^A-Z0-9]/g,"")`, after taking the part
after a `#` when a whole link was pasted (random: 12 from
`ABCDEFGHJKMNPQRSTUVWXYZ23456789`). **The lifetime is required and is a whole number of days from 1 to 30.**
Revoking marks the row (`revoked_at`, `revoked_by`); used, expired and revoked invites stay listed.

What infra grants (least privilege; ask before relying on anything else):
- api: DynamoDB read/write on the table and its indexes; `dsql:DbConnect` on the cluster (as `fh_api`; never
  `DbConnectAdmin`); on the data bucket S3 `GetObject*`/`List*` limited to `media/*` and `uploads/*` (presigned
  GETs, and the check that an upload arrived), `s3:PutObject` on `uploads/*` (the presigned upload, moving a PDF
  to `uploads/attached/`, and the copy on approval); on the archive bucket `GetObject*`/`List*` limited to `sources/*`, `cache/*` and `web/*` (presigned GETs of
  saved copies) and `s3:PutObject` on `sources/*` (an approved scan becomes a source file);
  `s3:DeleteObject`/`DeleteObjectVersion` on `uploads/*`, `media/*`, `sources/*`, `cache/*` and `web/*` only (an
  administrator's removal for good; never `exports/`); `lambda:InvokeFunction` on the image and copy functions;
  Cognito `AdminCreateUser`, `AdminSetUserPassword`, `AdminInitiateAuth`, `AdminRespondToAuthChallenge`,
  `AdminSetUserMFAPreference`, `AdminDeleteSoftwareToken`, `AdminGetUser`, `AdminUpdateUserAttributes`,
  `AdminListGroupsForUser`, `AdminAddUserToGroup`, `AdminRemoveUserFromGroup`, `AdminDisableUser`,
  `AdminEnableUser`, `AdminUserGlobalSignOut`, `DescribeUserPoolClient` (the app client's secret) and the others `infra/lib/auth.ts` lists, on this pool
  (`ConfirmSignUp`, `ResendConfirmationCode`, `ForgotPassword`, `ConfirmForgotPassword`, `RevokeToken`, and
  `InitiateAuth` refresh are unauthenticated client APIs that need no IAM but, on this client, its secret; the public `SignUp` is refused by the
  pool). 1024 MB, 29 s timeout.
- image: `GetObject`, `DeleteObject`, `DeleteObjectVersion` on `uploads/quarantine/*` (and `ListBucketVersions`
  on the bucket for that prefix), `GetObject`, `PutObject` on `media/*`, and `PutObject` only on
  `uploads/attached/*` (the clean copy of an attached picture) in the data bucket. export: `dsql:DbConnect` (as `fh_export`, read only) and `s3:PutObject` on
  `exports/*`.
- copy: `dsql:DbConnect` (as `fh_copier`: sources, their files, `fh.source_fetch` and the tree version; no people,
  no accounts) and `s3:PutObject` on `web/*` of the archive bucket: it can read, list or delete nothing there. It has
  Lambda's own way out to the internet, no VPC. 512 MB, 5 min timeout; four times a day (01:40, 07:40, 13:40 and
  19:40 UTC) and whenever the api asks; a failed run is not repeated by Lambda.
- Bundling: CDK `NodejsFunction` from the entry files above: esbuild, ESM (`index.mjs`), target node26,
  minified, `@aws-sdk/*` external (provided by the runtime), with a `createRequire` banner so CommonJS
  dependencies work — the same settings as `services/api/build.ts`; the image function carries the linux-arm64
  build of sharp, installed with `npm ci` from a copy of the root `package-lock.json` (the locked versions, each
  checked against its hash; a test holds the range and the lock together). Node 26, arm64, logs kept 1 month.
  If an entry file is missing, synth stops with a message; `-c allowMissingApi=true` synthesizes
  503/reject stubs for review only.

## A site on a machine of one's own

`npm run serve -- --config <data folder>/site.conf` (`services/api/src/disk/serve.ts`): the whole site as one Node process, for a family to rely
on. The operator's guide is [self-hosting.md](self-hosting.md). The router, the routes, the MCP server and OAuth are the same code; what differs is
behind the ports and in front of the router. `npm run dev` stays what it was, in memory and for developers.

| On AWS | Here |
|---|---|
| Cognito | `identity/provider.ts` over `state/state.sqlite`; the tests and `npm run dev` run the same provider in memory |
| DynamoDB | `disk/kv.ts`, a table of `state.sqlite` (`node:sqlite`, WAL, `synchronous=FULL`); what has run out is never read and swept hourly |
| Aurora DSQL | PGlite in the process, in `database/`, with every commit flushed to the disk (`db/pglite.ts` `durable`); or a PostgreSQL server (`DATABASE_URL`, `db/postgres.ts`). Migrations run at the start, without the statements about database roles |
| The two buckets | `disk/files.ts`, `files/data/` and `files/archive/` with the same keys. A file written over is kept as a version (90 and 365 days); `remove` takes every version |
| Presigned S3 links | `disk/links.ts`: `/local-media/<key>`, `/local-archive/<key>`, and `/local-upload/<key>` for the one `PUT` of an upload |
| The image function | `core/images.ts`, in the process, one picture at a time and eight waiting (`disk/pictures.ts`); beyond that `503 pictures_busy` |
| SES, and Cognito's own mail | `disk/mail.ts` through `disk/smtp.ts`; the words are `core/email-templates.ts` for both |
| The copy function, the nightly export, the buckets' lifecycle rules | `disk/jobs.ts`: timers, one run of each at a time. Exports go to `exports/<date>/`, 35 days of them |
| CloudFront | `disk/server.ts`: the shell read into memory at the start, `servedAs` and `securityHeaders` of `core/site-shell.ts`. TLS is the operator's proxy |
| The web firewall and the API's throttle | `disk/limits.ts`: the same two limits per place (an IPv4 address or an IPv6 /56), counted in memory, and `REQUESTS_PER_SECOND` (500, at least 420: three dozen places at their own limit) for the API as a whole; 50 requests under way and 100 connections for one place, 300 requests at once and 50 a second after that |

**The settings** are one file, `site.conf` (`disk/config.ts`; every setting is in `self-host.example.conf`, which a test reads). An unknown name is a
fault. It does not start: listening beyond this machine without a proxy, an `http` address that is not this machine's (both unless
`ALLOW_PLAIN_HTTP=yes`, which warns each time), an `https` address without `PROXY_ADDRESSES`, mail or a database elsewhere without checked TLS.

**Who is asking.** With `PROXY_ADDRESSES` a connection from any other address gets 403, and the visitor is the last address in `PROXY_HEADER` that is
not a proxy's. Without it the visitor is the other end of the connection and no header is read.

**Accounts.** Passwords: scrypt (N=2^15, r=8, p=3), two at once and forty waiting, four of them from one place, beyond that `limit`, which
counts as no try; whoever has shown a session or comes from a place the account was signed in to from has a line and a runner of their own. One at an older cost is stored anew when it
is next used. ID tokens: HS256 with a key of `keys.json`, named in the token (`kid`), replaced every 90 days, the one before believed for two hours
more; audience the site's own id. Refresh tokens: 32 random bytes, kept as SHA-256, a year from the sign-in, not rotated (the pool does not either).
Emailed codes and places are kept as HMACs. Wrong passwords: 10 in 15 minutes from one place for one address; 100 in an hour for one address from
everywhere, which does not hold for a place that account was signed in to from in the last 180 days. A code for a new password: 8 digits, an hour, ten tries.
Where codes are emailed, an account without a second step counts as having that one, so it gets no code for a new password. Authenticator keys are stored encrypted
(AES-256-GCM, `Hider`). A sign-in under way ends with every change of the password or the second step. A registration code can be renewed or used only for an account that a registration made
(`StoredUser.registration`), and only by the browser that began that very registration (`core/pending-registration.ts`, bound to the account's id).
An address without an account costs the same hash and counts the same, and mail to somebody who has only typed an address is not waited for.

**Links to files.** An HMAC over the method, the store, the key, the end, and how the file is delivered (or the type and exact size that may be sent). The
file comes from the site's own origin here, so whatever its link says only JPEG, PNG, GIF, WebP and plain text open in the browser, everything
else, PDF included, is a download, and all of it carries `default-src 'none'; sandbox`. An upload link takes one file once (`409` after that), three at a time for one account, and none when
less than `KEEP_FREE_MB` would be left (`507 no_room`).

**Without a mail server** (`config.mailless`) `POST /api/auth/register` and `/resend` answer with the registration code itself (`{next: "confirm", code}`), which
the page enters by itself; where there is nothing to finish the answer has a code that will not work. `js/config.js` says `noMail: true`, and the
pages speak of no email. `emailCodes` is false, so the second step is an authenticator app.

**One process** has a data folder open at a time (a lock the system holds, `state/lock.sqlite`). A script that needs the running site's database asks
through a table of `state.sqlite`, which only whoever may write in the folder can do.

**A backup** (`disk/backup.ts`): the record in one transaction as the export writes it, then `state.sqlite`, the keys and settings, then the files, with
a hash of each in `backup.json`; sealed into one file (`disk/seal.ts`: scrypt N=2^17, AES-256-GCM in pieces of 256 KiB, each bound to its place and to whether it is
the last). It is read to its end before anything is restored, and only plain files with names a backup can have are taken. A running site is told the key of the one
file, never the passphrase. `scripts/local-keys.ts --rotate` changes all keys and ends everything made with them (`disk/rotate.ts`). It is restored by `db/load.ts`: the migrations the export had, the rows, then the migrations since.

The API's tests run on both sets of implementations (`npm test`, `npm run test:disk`; `test/stores.ts`).

## Research scope and consent (family rule; enforced by the API and the MCP server)

The point of the MCP server is to let relatives bring their own agents and tokens to research the
family. Where that research may go is controlled by consent, not by who holds the token.

**The record itself** is researched without limit back along the direct lines, and sideways only as
far as first and second cousins of the two parents at the root (each cousin recorded as
themselves plus one generation around; no in-law ancestry).

**A branch is open for submissions when someone in it has approved research.** Every suggestion
(HTTP `POST /api/suggestions`, and what is sent through MCP) names an anchor person: `personId` — the
person it is about, or for `kind:"new-person"` the existing person the new one attaches to. The
suggestion is accepted for review only if the anchor is **in scope**:

1. **Direct lines (always open).** The anchor is a direct ancestor of the root children (any
   depth, including people reached only through a lead), the spouse of one, or a **deceased**
   child of one (an ancestor's brother or sister). The root children are the people of generation 0: an import takes
   them from `rootIds` of the family's configuration. A record that grew on the site has none to begin with, so **the
   first administrator to settle who they are becomes its root** (`core/roots.ts` `plantRoot`: `generation = 0` in
   their row, once, in the transaction that settles them, whether they added themselves, answered "Is this you?" or
   found themselves). It is not worked out from who is an administrator today: a member made one later has not opened
   their branch by it, and the root stays when the site is handed on. A record that has a root, hidden or not, is left
   as it is. The root themselves are not on the direct line, and neither is a husband's or wife's family: those open
   with consent.
2. **A consented branch.** Some registered user with `researchConsent: true` has linked themselves
   to person L ("This is me"), **an admin has confirmed that link**, and the anchor is L, an ancestor
   of L, a descendant of L, or the spouse of any of those. Consent given by one member opens that branch to **every** signed-in
   relative and their agents; switching it off closes it again for new submissions (pending ones
   stay in the queue for the admin to decide).
3. **Unattached people.** The anchor is **not attached to the living family's tree**: take everyone
   connected to them through any number of family links (parent or child, possible (lead) ones
   included, adoptive or step relation, spouse or partner, in either direction); **nobody in that group
   is `living` or `minor`**. Such a group belongs to nobody's branch, so there is nobody to ask: a
   relative whose parents are not yet known, and the wife and children that research finds for them,
   all stay open. Anyone connected, however distantly, to a living person (everyone in the main tree)
   is decided by rules 1 and 2 alone, so a living person or child is never open by this rule.
**A link counts only once an admin has confirmed it.** "This is me" is self-declared: any registered
user can pick any living adult from the tree. So the link is *pending* until an admin, who knows who
the account belongs to, confirms it on the Users page (`linkStatus: "none" | "pending" | "confirmed"`
on the profile). The person may switch research consent on while the link is pending, but **only a
confirmed link opens a branch**: the branch is open exactly while consent is on *and* the link is
confirmed, and closes for new submissions the moment either stops being true (consent switched off,
the link re-pointed to someone else, which makes it pending again, the link cleared, or an admin
rejecting or removing it; rejecting clears the link and switches consent off). An admin's own link is
confirmed at once, since no second admin would know better; it still opens only the admin's own branch.

There is **no admin bypass**. The two roles are separate: a family member's consent decides whether
submissions about their branch are possible at all; an admin decides, after submission, whether
each one joins the record. An admin who wants to submit about a closed branch needs that branch
opened by one of its members like anyone else (an admin's own consent opens only the admin's own branch).

Otherwise the request is refused: HTTP `403 {error:"branch_closed", message:"No one in this branch
of the family has approved research yet. A relative in this branch can register, link themselves in
the tree and switch on research consent on their account page."}`; the MCP tool returns the same
text as a tool error. A suggestion with no `personId` (general note, story idea) is allowed only
for kinds `story` and `other` and may not propose people.

**A member's own entry is always open to them.** The branch rule is about other people researching
someone, so a suggestion whose anchor is the account's own person (`custom:person_id`), a journey's
traveller who is that person, and a fact's person who is that person are accepted whatever the
branch's switch says; everyone else the same suggestion names still has to be in scope. This holds for
every kind that goes through the suggestion service (facts, journeys, stories, "Help wanted" reports
and re-checks); picture tags are outside the scope rule altogether.

**Everyone a change names is checked as its own person is**, wherever that person is: the other end of a
family link, a co-parent, shared parents, whoever is put on a journey or whose entry on it is changed, the
people in a new picture, and for a record whoever's service a battle is put on and whoever the record it would
replace is about. Otherwise joining someone of a closed branch to an open page would open them. A person the
same change adds is in no branch yet, and a traveller sent back as the journey has them is not checked.

Regardless of scope: nothing joins the record until an admin approves it, and sources are required.
(Earlier limits on what may be recorded about living people and children were lifted on 24 Dec 2026:
see "Living people and children" at the end.)

API surface for scope:
- `GET /api/people/{id}` adds `research: {open: boolean, reason: "direct-line"|"consented"|"unattached"|"closed", via?: {personId, name}}`
  (`via` = the linked person whose consent opened it; never the account's email). Where several rules
  apply, the reason is the first of direct line, consent, unattached.
- `GET /api/research/scope?personId=` → the same object; `GET /api/research/open` →
  `{directLine: true, branches:[{personId, name, since}]}` (the linked people whose branches are open).
- MCP tools `get_research_scope {personId}` and `list_open_branches {}`; the `update_person`
  description and its topic state the rule so agents check scope before doing the research.
- Who the consents open is worked out for everybody at once, for a record and a list of consents (`openedBy` in
  `core/tree.ts`), and each question is then a look: `list_under_researched` asks it of everybody it may list
  (`test/research-scope.test.ts` holds it to the rule as asked of one person at a time).
- `PATCH /api/me {researchConsent}` requires `personId` to be linked first (400 `link_required` otherwise);
  the link may still be pending. `PATCH /api/me {personId}` sets `linkStatus` to `pending` (`confirmed`
  for an admin's own link; unchanged when the same person is sent again); `(admin) POST
  /api/admin/users/{sub}/link {confirm}` confirms or rejects. `GET /api/me` and the admin users list carry `linkStatus`.
- Storage: `CONSENT`/`<personId>#<sub>` items (one query lists all open branches). The item is
  written **only when consent is on and the link is confirmed**, and removed as soon as either stops
  being true; both writers (the profile update and the admin's link decision) go through the one rule
  (`openBranchOf` in `core/profile.ts`), removing before they write the profile and adding after.
  `since` is the time the branch opened. Scope is computed in `core/tree.ts` (pure function of the
  snapshot and the consent list) and cached with the snapshot.

Account page wording: "Open my branch of the family for research. Any signed-in relative, and
the research agents they connect, may then send in findings about me, my ancestors and my
descendants. Everything still waits for an admin to approve it, and you can switch this off at any
time." Off by default. While the link is pending the Account page says "Waiting for an admin to
confirm this is you" and explains that the branch opens once the link is confirmed (and consent is
on). The admin Users page shows who has consent on, since when, the linked person and whether the
link is confirmed, with **Confirm** and **Reject** beside a pending link and **Remove link** beside a
confirmed one.
Profiles show "Open for research" or "Closed: no one in this branch has approved research yet",
and the Suggest form is disabled with that explanation when closed (for admins too).

## Birthplaces and the map (Places view)

Every person's birthplace is normalised at build time by `tools/places.ts`
(called from `tools/build.ts`), using the place **and the date**, because borders moved:

- `born.cc` — the modern country, ISO 3166-1 alpha-2 (`US`, `GB`, `DE`, `RU`, `CH`, `IE`, `FR`, `NL`, …)
- `born.rg` — the modern first-level region: US state postal code (`TN`, `PA`); for the UK the nation
  (`ENG`, `SCT`, `WLS`, `NIR`); for Germany the state (`NI`, `HE`, `RP`, `BW`, `BY`, …); for Russia
  the oblast (`SAR`); for Switzerland the canton (`VD`); empty when unknown
- `born.then` — what that place was called politically **when the person was born**, e.g.
  "Plymouth Colony", "Province of Pennsylvania", "Southwest Territory", "Kingdom of England",
  "Kingdom of Great Britain", "Electorate of Hanover", "Kingdom of Hanover", "German Empire",
  "Russian Empire (Volga German colony)", "Old Swiss Confederacy"
- `born.q` — `"exact"` when the place names a town/county, `"region"` when only a state or
  country is known, `"guess"` when the text hedges ("probably", "perhaps", "assumed") — guesses
  are counted separately and drawn lighter
The light index carries them as `bc`, `br`, `bt`, `bq`. Unknown or unparseable places get none;
the build writes `research/_places-report.txt` listing every place string it could not resolve.

`data/places.json` (static mode) / `GET /api/places?scope=direct|all&from=&to=` (api mode) →
`{total, unknown, countries:[{cc,name,count,guess, regions:[{code,name,count,guess}],
 then:[{name,count,from,to}]}]}` (`total` = people placed, the sum of the counts; `unknown` = people in
the same scope and years with no resolved birthplace; the app shows "total of total+unknown") where `scope=direct` counts only direct ancestors (default) and
`from`/`to` limit by birth year. `GET /api/search` accepts `country=` and `region=`.

**Birth events** (what the globe and its time slider run on, so scrubbing and playing never ask the server):
`births` inside `data/places.json` (static mode, written by `tools/build.ts` from `births()` in
`tools/places.ts`) / `GET /api/places/births` (api mode, `birthEvents()` in `core/tree.ts`; signed-in like
every other read, computed from the same index as `/api/places`, so approved changes are in it) →
`{v:1, then:[name…], rows:[[year, cc, rg, then, flags, n]…], names:{"CC": country, "CC/RG": region}}`.
One row per distinct kind of birth, with **no names and no ids**: `year` is the four-digit year in `born.d`
(0 when there is none: such people count only under "all years"); `cc`/`rg` the modern country and region
(`""` when unknown; an empty `cc` is an unresolved birthplace, which is what `unknown` counts); `then` an
index into the `then` list (-1 for none); `flags` 1 = the place is a guess, 2 = a direct ancestor (`gen > 0`);
`n` how many people share the row. Rows are in year order and add up to everyone in the record, the living
and children included, exactly as `/api/places` counts them. The browser gets it through `store.births()`
(null when a data build or API predates it; the view then falls back to asking `store.places` per change,
without Play).

Places view (`#places`, `web/src/places.ts` + `web/src/globe.ts`):

- **The globe** is the centrepiece: an orthographic globe (`d3.geoOrthographic`) drawn on a 2D `<canvas>` at
  the device's pixel ratio, with the sea, a graticule, land, country borders and, once the view is over North
  America, US state borders. Countries with births are tinted on the count scale (the United States gives
  way to its states when they show), guesses lighter. On top, one **marker per place**: each US state (at
  its outline's centroid), each other region that has coordinates in the small `ANCHOR` table in
  `places.js` (England, Lower Saxony, Vaud, Saratov…: add a line there when the record gains a new region
  code; a region without one is counted in its country's marker) and the rest of each country in one more.
  Area is proportional to the count; a partly guessed place shows its certain share solid inside a paler
  disc. The largest markers carry their name; hovering (or, on a touch screen, tapping) any marker,
  country or state shows a small label: the name now, the name then, and the count.
- **Turning it**: drag (trackball rotation with quaternions, with a little inertia), pinch, or click the
  globe and scroll to zoom (an unfocused globe lets the page scroll; `touch-action: pan-y`, so a vertical
  swipe on a phone scrolls the page and a sideways one turns the globe), double-click or the reset button to
  return. Keyboard: the globe is focusable; arrow keys turn it, `+`/`-` zoom, `Home` resets. Zoomed in, the
  globe stays round, like a lens.
- **Picking**: clicking a country chooses it (the globe goes there, the legend and the detail panel list its
  states or regions); clicking a marker, or a state once the United States is chosen, opens the People list
  filtered to that place. On a touch screen the first tap shows the label, which carries the link.
- **The time slider**: one year scrubber (`<input type="range">`, earliest birth year to now, with births per
  decade drawn behind it), Play/Pause (about 27 seconds end to end) and "All years". Two readings of a year:
  "Everyone born up to this year" (cumulative) and "The generation alive then" (births in the 40 years up to
  it). As the year moves, the markers and tints grow and fade, a large year readout and a caption name what
  the birthplaces of those 40 years were called ("Plymouth Colony · Kingdom of England"), every list
  underneath is recounted, and, with **Follow the family** on, the globe glides to the count-weighted
  centre of the births in view, so the family is seen crossing the Atlantic and moving west. Dragging or
  choosing a country switches following off; the switch turns it back on. "Direct ancestors / Everyone"
  chooses who is counted. People with no birth year are counted under "All years" only.
- **Underneath** (and all there is when the geometry or the libraries are missing): the ranked bars by modern
  country, "Borders then and now" (the historical names with counts and years: "Russian Empire (Volga German
  colony): 4, 1830–1862", so nobody reads modern borders back into the past), and the detail of the chosen
  country: a tile-grid of US states, or a region list. Every count links to the People list filtered to that
  place (the link is by place, not by year).
- **Accessibility and motion**: the canvas is `role="img"` with a text alternative summarising the current
  counts, and a polite status line says the same after the year settles (never while playing); everything on
  the globe is also in the lists. With `prefers-reduced-motion` nothing glides or eases: following starts
  off, moves snap, and Play steps a decade at a time. Play pauses when the tab is hidden; the globe redraws
  only when something changed, not at all while off screen, and the view removes its listeners, timers and
  the globe when the route changes. Light and dark themes both come from the site's colour tokens.

The map geometry is two bundled files, `web/geo/countries-110m.json` (world-atlas 2.0.2: Natural Earth)
and `web/geo/states-10m.json` (us-atlas 3.0.1: US Census Bureau), both TopoJSON and public domain. They
ship with the app shell (the static build copies `web/geo`, the CDK deployment uploads it, the local
server serves it) and each of those writes `geo: true` into `js/config.js` when
`web/geo/countries-110m.json` is there. Nothing else about the map comes from the network.

## Service, places to see and saved copies

All three are built by `tools/build.ts` with `tools/service.ts` (pure functions, tested in
`tools/service.test.ts`). Service and places to see come from the hand-checked supplement that carries them
(`research/_supplements/military-and-museums.json`: `service`, `places_to_see`, `likeness_leads`,
`service_checks`, `open_questions`).

**`data/service.json`** / `GET /api/service` →
`{wars:[{id,label,from,to,count,span?,sides?:[{id,label,count}]}], entries:[…], likeness:[{id,name,years,rel,description,why,url?}],
 people, checked, open:[text…]}` (the API adds `sources:[…the source records the entries cite]`; the static store joins the same).
- **Wars** are a fixed chronological list with stable ids (`WARS` in `tools/service.ts`): `pequot-war`,
  `colonial-militia`, `king-philips-war`, `french-and-indian-war`, `american-revolution`, `state-militia`,
  `war-of-1812`, `civil-war`, `world-war-1`, `world-war-2`, `korean-war`, `vietnam-war`, `cold-war`,
  `unidentified`. `from`/`to` are years (`to: null` = to the present; both null for `unidentified`); `span: 1`
  marks a long stretch of militia or peacetime service rather than one conflict. Only wars with entries are
  listed. `sides` is present only where the family stood on more than one side (`union`, `confederate`,
  `both` = served on both in turn).
- **An entry** is `{id, war, label, also?:[war ids], detail?, side?, sg?, person, name, years, rel, gen?, unproven?, via?, viaName?,
  branch, unit, rank, from, to, engagements:[…], fate, files:[…], grade, ties, src:[n]}`. `war` is a war id (`label` its
  name; `also` further wars the same service covered; `detail` the supplement's own wording when it says more).
  `person` is a person id with `name`, `years`, `rel` joined from the record (`gen` when a direct ancestor;
  `unproven: 1` when that person is only a lead to the family), or `null` for a relative who has no profile of
  his own: then `name`/`years`/`rel` come from the supplement and `via`/`viaName` name the profile the entry is
  shown on. `grade` is the identification (`confirmed`, `probable`, `lead`); `files` are the record files still
  unread; `src` are built source numbers, translated from the supplement's own source keys by the mapper
  `applySupplement` uses for people. **The build also adds those numbers to the `src` of the profile the entry
  is shown on**, so they are listed, counted and cited-by like every other source. An entry whose person has
  left the record is dropped with a line in `research/_merge-report.txt`.
- `people` = people with at least one entry; `checked` = men of military age who were looked for and not found
  in any service record; `open` = the records still to pull; `likeness` = possible likenesses not yet proved
  (shown as text and links with the reason each is unproved, never as that person's portrait).

**`data/visit.json`** / `GET /api/visit` →
`{regions:[{id,label,country,places,graves,near?}], entries:[…], graves:[{place,rg,near_home?,people:[{id,name,years,rel}]}], unplaced}`.
- **An entry** is `{id,title,institution,town,region,country,rg,kind,relevance,people:[{id,name,years,rel}],what,catalogue,url,visit_note,media?,near_home?}`:
  `kind` is one of `museum object | manuscript | monument | flag | battlefield | cemetery | building | marker`;
  `relevance` is `names` (names this ancestor), `unit` (their unit or community) or `context`; `rg` is the
  region group (`US-PA` for a US state, a country code such as `BM`, or a slug of the country); `media` is a
  built media id when a supplement's photo list names the entry's `image` and the built media has it (the id
  rule of `tools/photos.ts`); `near_home: 1` for the US states the family config lists as near home
  (`home.states`). Entries are ordered by region, then relevance.
- **Regions** run near home first (the config's `home.states`, in that order), then the United States by state, then
  other countries. The state of Washington is labelled "Washington" and the capital "Washington, D.C.".
- **Graves** are the burial places already on people (`buried.p`), one line per burial ground, for everyone a
  `cemetery` entry that names them does not already cover. A burial place is sorted into a region by what its
  wording allows: the text names a state or country (`tools/places.ts`, tried with and without bracketed notes and
  lot numbers); or the same ground is named in full on someone else; or the town in the text is the town of that
  person's own death, home or birth place, which names the state. The rest are in the region `elsewhere`
  ("Elsewhere", listed last); `unplaced` counts them.

**Saved copies.** The family requires that every cited source is kept as a downloaded copy, not only as a
link. `<workspace>/archive/index.json` maps each source URL to its saved files; the build turns that into
`api-data/copies.json` (which the import stores as rows of `fh.source_file`): per source number, `file` (as served, or as rendered in a browser
when the download was refused), `text` (readable text), `pdf` (a browser's PDF) and `wayback` (the Internet
Archive's capture, downloaded), each an object key in the archive bucket: `sources/<file>` for a file in
`archive/sources`, and `cache/<branch>/<file>.txt` for page text a researcher saved by hand under
`research/<branch>/cache/` (it becomes the `text` copy when the archive has none; `sync-archive` uploads it), so
that "Copy kept" always has something to open. A blocked download is not a copy. **The static site must never
refer to archive paths** (the archive is
not published with it): `site/data/sources.json` carries only `kept` and `wb`, and static mode shows "Copy
kept" and the Internet Archive link.
- The API reads the saved copies with the record (rows of `fh.source_file`), keeps the paths server-side
  (`snapshot.copies`) and gives every source it returns `copy: [kinds]`.
- `GET /api/sources/{n}/copy?kind=` takes a source number and a kind and **never a path**: the object key
  comes from the snapshot and must match `sources/<one file name>`, `cache/<branch>/<one file name>.txt` or `web/<host>-<hash>.<html|txt|pdf|jpg|png|gif|webp|tif>`
  (`core/copies.ts`; anything else in the snapshot is ignored). The answer is a `302` to a presigned GET on the archive bucket, valid five minutes,
  `Cache-Control: private, no-store`. The signed link fixes the response type and `Content-Disposition` from
  the file's extension: `.txt`/`.json` → `text/plain`, inline; `.pdf` and images → their own type, inline;
  **everything else, HTML above all → `application/octet-stream`, `attachment`**. Stored third-party HTML is
  therefore never rendered, on the S3 origin or anywhere else, and never in the site's origin.
- The app (api mode) shows, beside each source's outbound link, "Saved copy" with **Text**, **As saved**,
  **PDF** and **Archived capture** for the kinds that exist, the Internet Archive link when there is one,
  and "Link only" when there is a link and no copy.
  The Sources view says how many sources have a saved copy and how many are link only. Copy links are plain
  links (`target="_blank" rel="noopener"`); when the API has not answered for 45 minutes the app renews the
  session before opening one.

**Pages cited on the site.** A source that enters the record on the site has its page fetched by the site itself
(`core/web-copies.ts`), so that it has the same "Saved copy" links as one of the research.

- **Which.** Every source with an address that no import made and that has no copy: read from `fh.source`
  (`import_hash` null, numbered above 100,000), so it does not matter how it came in (an administrator's own, a published
  story or life story, an approved suggestion, change, journey or record, an assistant's), and those from before this
  existed are found too. A waiting suggestion is not a source yet and nothing of it is fetched. A source of
  the research is never fetched here, the journeys file's included.
- **When.** The write only writes the source. After it, the api asks the copy function for a run (an
  asynchronous invocation, given 1.5 s; a failure is logged as `source_copies_not_started` and nothing else
  happens), and the schedule takes whatever is still wanted. One run: at most 40 addresses, none begun after 200 s, 10 s for
  each, a second between two of one site, an address once for all the sources that cite it. A source that a run ended
  on (left `trying`) is taken after all the others. The tree version moves with the first copy a run keeps, then at most
  once a minute, and at the end: every running copy of the API reads the whole record again each time. A run that is
  killed leaves at most its last minute unannounced, and the next run announces that first.
- **How much.** One account's cited pages are copied up to 30 a day (`COPIES_PER_DAY`), and up to 300
  (`ADMIN_COPIES_PER_DAY`) where an administrator added the source or let it in, their own editor of sources included.
  Past that the source is recorded with its link as ever, and its row of `fh.source_fetch` is there from the start as
  `given-up` with no reason and no attempts: the administrators' list says that it was not fetched for that reason and
  offers **Try again**, and the change log's entry has the outcome `over-allowance`. What one account's pages add to the
  archive is at most 200 MB a day (`BYTES_PER_DAY`; the account that wrote the source last): past that a page is
  `waiting` for the next day, its tries not counted.
- **What is kept.** What a file is comes from its bytes. A page (up to 5 MB): as it was served (`file`) and its readable
  text (`text`: the page's title, address and day, then what a reader sees, without menus). A PDF or a picture (up to 15 MB): the file
  (`file`). A plain text: `text`. In the archive bucket under `web/`, stored and handed over by the rule above: a saved page
  never runs as a page. The rows are in `fh.source_file` with `added_by = 'web'`, and `copy_kept` is set.
- **How long.** Reading a page takes a bounded time whatever it is made of: one of more than 600,000 tags and runs of
  text is `too-large`, and one the reader fails on is `unsupported`.
- **What is not.** An error status, a "prove you are human" wall, a consent page, a login page (or being
  sent to one), a "page not found" served as a page, a page with fewer than 200 characters to read. Nothing of it is stored, only
  the reason (`fh.source_fetch.reason`): `bad-address` (only `https` is fetched), `not-public`, `unreachable`, `timeout`,
  `redirects`, `too-large`, `status` (with the number), `not-found`, `blocked`, `consent`, `login`, `empty`, `unsupported`,
  `storage`, `interrupted`.
- **Again.** After 6 hours, 1, 3 and 7 days, five tries in all; then it is given up. `bad-address`, `not-public`,
  `too-large` and `unsupported` are given up at once. When the source's address is changed the new one is fetched as if it
  were a new source, and the copy of the old one is hidden once the new one is there. A copy an administrator hides or removes
  is not fetched again unless they ask.
- **For an administrator.** `GET /api/admin/source-copies` → `{kept, missing: [{n, title, url, state, reason, httpStatus,
  attempts, lastAt, nextAt, olderCopy}]}`, `state`: `wanted`, `trying`, `waiting`, `given-up`, `removed` (its copy was hidden or
  removed). `POST /api/admin/source-copies/{n}/retry` → `{ok, state}` starts its tries again (`409 has_copy`, `no_address`,
  `research_source`). On the page **Admin → Sources**: "Web pages without a saved copy", with **Try again**.
- The only request that leaves the site is the `GET` of the cited address, through `deps.web` (`WebFetcher`, which refuses what is
  not public). The log has counts and reasons (`source_copies`), never an address or a title. That the site will ask a host
  for a copy is in the change log from the moment the source is made (`web-copy-wanted`, the
  host alone); the copies themselves are not: `fh.source_fetch` says when and what.
- **How long an address may be.** A source cited by a member or an assistant has an address of at most 500 characters
  (`MAX_ADDRESS`, as for a picture; `400 invalid_source` or `invalid_suggestion`), for the page is fetched. The research's
  own come in through the import at any length, and an administrator's editor of sources takes 2,000.

**In the app.** *In uniform* (`#service`): a scale from the first war to the present, a button per war, then
the wars in order, each with the people who served (grouped by side where `sides` is present): name linked to
the profile, relationship, rank, unit, dates, the grade as a pill, and a disclosure with engagements, fate,
what ties the man to the record, the record files still unread and the sources. "Direct ancestors only"
filters on `gen`; entries graded `lead` (or whose person is `unproven`) are marked and are hidden unless
"Show unproven leads" (the same stored preference as the fan chart and pedigree) is on. It closes with
"Possible likenesses, not yet proved". *Places to see* (`#visit`): "Within a day's drive of home" first (the
`near_home` entries, what names an ancestor first), then "Further afield" by region; filters for kind, region
and the three relevances ("Names an ancestor" and "Their unit or community" on to begin with, "Context only"
off; context-only entries come last and are drawn quieter); each region ends with its family graves. A profile shows a **Service** block for its entries and a **See it in
person** block for the places that relate to the person. MCP: `list_service` and `list_places_to_see` read the
same two files.

## Blood, half and step relations

`parents` holds **biological** (or legally recorded) parents only, and the fan chart, pedigree,
ancestor counts and relationship labels follow those. Step relations are derived, never stored as
parent links:

- The build adds `steps: [{id, via, kind}]` to a person for each husband or wife of one of their
  parents who is not their own parent. `kind` is `"step"` (married the parent after the person was
  born: a step-parent), `"earlier"` (an earlier marriage of the parent) or `"other"` (order unknown).
- Someone who married a direct ancestor without being one gets the relationship label
  "Step-great-grandmother" and `stepGen`, or "Earlier wife of …" when the marriage came first.
- The profile's Family panel shows, as separate groups: Parents; Possible parents (leads);
  Step-parents and a parent's other marriages; Spouse(s); Children; Stepchildren; Brothers and
  sisters (same two parents); Half-brothers and half-sisters (one parent in common);
  Step-brothers and step-sisters (a step-parent's children).
- A suggestion that adds a parent must say which kind it is (`proposed.relation`:
  `"parent"`, `"step-parent"`, `"adoptive-parent"`); only `"parent"` becomes a `parents` link.
  Adoptive parents are recorded as `adoptive: [ids]` on the child (shown as "Adoptive parents",
  not drawn in the pedigree unless the family asks for that line to be followed).

## API implementation notes (services/api; these are part of the contract)

Things the first build of `services/api` settled that the sections above left open. The code is the
reference: `src/deps.ts` (`AppDeps`, the `deps` every route and the MCP/OAuth modules receive),
`src/ports.ts`, `src/routes/*.ts`.

**Registration and sessions**
- Registration checks the invite before it touches Cognito, so without a valid invite nothing can be
  learned about which emails have accounts. Registering an email that already has a confirmed account
  answers exactly like a new registration (`{next:"confirm"}`) and changes nothing. What becomes of a
  registration that was never confirmed when its address is registered again is the table under "Routes:
  registration and sign-in".
- **Accepted: an invite can be spent to learn whether one address has an account.** Whoever holds a person invite can
  register address A with it and then address B of their own: when A had an account the invite is still theirs and B
  gets its code; when it had none the invite was spent on A and B gets nothing. The answers could be made alike, but
  not whether the email arrives, short of ending an invite at the first mistyped address. It costs the invite (an
  administrator made it for one named person, and sees what became of it), it tells of one address, and an address
  without an account gets an email it did not ask for.
- **A confirmation only counts in the browser that registered.** `register` sets
  `fh_reg` (`HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=86400`) and stores its hash in
  `PENDINGREG#<sha256(email)>`/`META` (ttl 24 h); `confirm` needs both to match, else `400 invalid_code`.
  This stops someone pre-registering a relative's (or an admin-list) email with a password they know and
  having the real owner confirm it. The app tells people to enter the code in the same browser, and what to do without it.
- Error codes: login `401 invalid_credentials` (one answer for wrong password / unknown email / disabled),
  `403 not_confirmed` (only with the right password); second factor `400 invalid_code`, `401 signin_expired`
  (no sign-in waiting, or it ran out: start again), `409 setup_required | not_in_setup | email_code_unavailable`,
  `429 too_many_attempts`; `PATCH /api/me` with `personId` `410 link_by_admin`; register `400 invite_invalid | weak_password |
  invalid_input | registration_failed`; confirm/reset `400 invalid_code`; `429 too_many_attempts`;
  everywhere `401 unauthorized | expired`, `403 forbidden` (also the CSRF refusal), `404 not_found`,
  `405 method_not_allowed`, `413 too_large` (bodies over 64 kB), `500 internal`. Unknown `/api` paths
  answer 401 to anonymous callers.
- Every answer of the API says whether it may be kept: `Cache-Control: no-store`, unless a route sets its own (the
  router adds it to one that says nothing). CloudFront keeps none of them, errors included: every behaviour that goes to
  the API has the managed policy `CachingDisabled`.
- CSRF additionally refuses a request the browser marks `Sec-Fetch-Site: cross-site`.
- **Signing out everywhere** (`signOutEverywhere` in `core/accounts.ts`), in this order: the identity provider's
  global sign-out (no refresh token works again; when it cannot be reached nothing has changed and it can be tried
  again); the mark below, which refuses the ID tokens that are out; and,
  unless the caller said otherwise, `tokens.revokeAllForUser`. In the audit trail as `signed-out-everywhere`. **A
  password reset does not do this**: sessions, assistants and tokens that are open stay open, in Cognito and in the
  in-memory provider alike, and a two-factor reset ends browser sessions but no assistant or token. The security
  notices and the reset page therefore name "Sign out everywhere" as the way to end them.
- Every request that is not a GET reads the account row afresh, so a change an administrator has just made is not
  half a minute old there.
- **Ending the ID tokens that are out** (`endIdTokens` in `core/session.ts`): a mark `SIGNEDOUT#<sub>`/`META`
  `{before, mark}`. A token issued before it answers `401 expired`. It is read with a consistent read on every
  request, so it holds on every warm function at once. "Sign out everywhere", a changed administrator role, a
  two-factor reset, taking an account off its person, disabling and removing an account all write it. `before` is
  3 seconds ahead of now, because `iat` counts whole seconds by Cognito's clock, which may run ahead of ours. For
  40 seconds after a mark the account row is read again at every request, so nothing is served from the row a
  function holds. Whoever may still sign in is not kept out by the margin: when a sign-in or a refresh brings a
  token inside it, the server asks Cognito once more (a refresh token that was ended is refused there) and lets
  that one token in by its hash (`SIGNEDOUT#<sub>`/`LETIN#<sha256>`, good for that mark only).
- `status = 'disabled'` on the account row (`fh.account`) refuses every session of the account. Disabling also
  signs the user out of Cognito and deletes all their bearer tokens. (`valid_after`, on rows from before the mark
  was used for all of this, is still honoured and no longer written.)
  Admins cannot change their own admin flag or disable themselves (`400 cannot_change_self`).
- Bearer tokens never carry admin rights (`isAdmin` is false for a bearer caller, whoever owns the token;
  `assistantAdmin` says that this very connection was given them, see "Change sets, and what an assistant may do"),
  and the account behind a token is re-read on use. Personal tokens: `fhp_…`, at most 10 per user, expire
  after one year; `GET /api/me/tokens` also returns `expires`. OAuth: `fha_…` (1 h) / `fhr_…` (60 d,
  rotating; replaying a used refresh token revokes the whole authorization; marker `TOKENUSED#<sha256>`/`META`).
- *Ending a connection.* The index that lists an account's tokens lags, and an app may be renewing its access at
  that very moment, so a revocation first writes a marker: `GRANTREVOKED#<sub>#<grantId>`/`META` for one
  authorization (kept as long as a refresh token lasts), `TOKENSREVOKED#<sub>`/`META` with the time (`at`) for
  everything the account has (kept as long as a personal token lasts). Every use of a token reads both with
  consistent reads, and issuing reads them again after storing a new pair and deletes it when one is set. A token
  the revocation did not find is therefore worth nothing, and neither is a code allowed before `at`. A personal token
  and an authorization code are made by a browser session, so once one is stored the mark on that session is read
  again too (`sessions.endedSince`): a session that was ended while it made one is left with nothing (`401`).
- `PATCH /api/me`: `personId` must be a person in the record who has no death recorded and is not a
  minor (`400 invalid_person`: an account holder is an adult); `null` clears it, which also switches
  research consent off. `linkStatus` cannot be set here (`400 invalid_input`): only an admin confirms a link.
- `POST /api/admin/users/{sub}/link`: `404` for an unknown account, `400 invalid_input` unless `confirm`
  is a boolean, `409 no_link` when the account has no link (or, for a confirmation, the linked person
  has left the record), `409 link_changed` when `personId` is sent and is no longer the link.
  A profile that has a `personId` but no `linkStatus` reads as `pending`.

**Reading**
- Lists that are not bare arrays in the route table: `GET /api/suggestions` → `{suggestions:[…]}`,
  `GET /api/admin/suggestions` → `{suggestions:[…]}`, `GET /api/admin/invites` → `{invites:[…]}`.
- Limits: `/api/search` `limit` default 50, max 500; `/api/sources` default 50, max 200; `q` at most 200
  characters and 8 words; `/api/tree` returns at most 5,000 people and says `truncated: true` when cut;
  people reached only through a possible parent carry `lead: true`. Defaults: `up` 4, `down` 0.
- Search is accent-, case- and punctuation-insensitive (`o'dell` = `odell`, `saint etienne` = `Saint-Étienne`);
  the light record's `q` is lower-case and accent-free with punctuation kept, and also covers `lived`.
- `GET /api/relationship` → `{label, inverse, path}`: `label` is what **a is to b**, `inverse` what b is to a.
  Blood relations follow `parents` only. Relations by marriage: "husband"/"wife", "father-in-law",
  "son-in-law", "brother-in-law", "wife of uncle"; a marriage to an ancestor reads "stepmother" /
  "step-great-grandmother" only where the child's `steps` entry says `kind:"step"`, "earlier wife of …"
  for `"earlier"`, and plain "wife of …" otherwise.
- `GET /api/index` sends `ETag: "<etag>"`; `If-None-Match` may be the header value or the bare `etag` from the body.
  Large JSON responses are gzipped when the client accepts it.
- `GET /api/places`: `count` includes guesses and `guess` says how many of them are guesses; `total` is
  the sum of the counts; `unknown` counts people in the same scope and years with no resolved birthplace
  (living people count like everyone else, placed or not); with `from`/`to`, people without a birth year are left out.
  Region names are built in for US states, UK nations, German states and the handful of other regions the
  record uses (Saratov, Vaud, South Holland, Sardinia…); any other region shows its code.
- `GET /api/places/births`: no parameters; the rows add up to `total + unknown` of `GET /api/places?scope=all`,
  and the rows with flag 2 to those of `scope=direct`; the year is the one `from`/`to` filter by.
- Media: only file names the snapshot refers to are served; anything else is 404. The presigned URL is
  dated at the start of the hour and valid for two hours from then.

**Suggestions and patches**
- A suggestion with no `personId` (kinds `story`/`other` only) must not carry `proposed` at all
  (`400 anchor_required`). An unknown `personId` is `404 unknown_person`. `proposed` holds values for a
  person and nothing else: the fields of the record (`name`, `born`, `lived`, `born.d` for a part…) and the
  words for a relative (`parent`, `spouse`, `relation`…); any other key is `400 invalid_suggestion`, and the
  kinds `journey` and `fact` take none (what they propose goes in `journey` and `fact`, where everyone named is
  checked). What the server keeps in there for itself (`fact`, `journey`, `story`, `tag`, `change`, `applied`…)
  is never a sender's to write. `proposed` containing
  `parent`, `parents` or `parentId` needs `proposed.relation`; a `proposed.relation` of `step-parent` or
  `adoptive-parent` cannot be approved with a patch that sets `parents`. At most 50 pending
  suggestions per person (`429 too_many_pending`). Each listed source needs a title; links must be http(s).
- Decisions: `409 already_decided`, `400 invalid_patch` (with a message saying what is wrong).
  `patch` may be one op or a list of up to 20 applied in order (later ops may use a person an earlier
  `addPerson` creates). The stored patch keeps one op as an object and several as an array; it is applied as row
  changes in the transaction of the decision.
- What a patch may do: `set` fields `name, sex, side, group, status, years, rel, gen, possible, living,
  minor, isNew, born{d,p}, died{d,p}, buried{p,u}, lived, relVia, aka, parents (≤2), leadParents,
  adoptive, spouses[{id,m}], src, evidence, summary, wall, changes, bio, timeline[{d,t,s}]`; `null`
  removes a field. Not `id`, `photo`, `media`, `steps`. Ids and source numbers must exist; a descendant
  cannot become a parent; all text loses markup (`bio` keeps only `<b>`, `<i>`, `<em>`); links must be
  http(s). `addPerson` needs a new id (`[a-z0-9-]`, ≤ 64) and a name.
  A `set` of `born`, `died` or `buried` changes those fields part by part (`{born:{d}}` keeps the place);
  when `born.p` changes, the build's `born.cc/rg/then/q` are dropped until the next data build places it again.
  `addSource` takes `{title, url?, citation?, says?, quote?, kind?}` (url or citation required), gets the
  next free number and `checked:"suggested"`, `from:"suggestion"`. Spouse links are made two-way.
- **Living people and children:** no restriction (see the final section). `living` and `minor` are
  ordinary flags a patch may set or clear; a patch may record the same fields for a living adult or
  a child as for anyone, `addPerson` accepts them, notes are attached to them, and setting a flag
  removes nothing. The safeguards are the ones that apply to everybody: research scope when a
  suggestion is sent, and an admin's decision before anything joins the record.
- A patch that no longer fits the record when it is approved (its person is gone, say) is refused with
  `409 conflict`, and nothing is written.

**Research scope**
- "Ancestor" means the same in both rules: proven parents and possible parents (leads). The root
  children are the people with `gen === 0`; they themselves are never opened by rule 1.
- The check on `POST /api/suggestions` reads the consent list fresh, so switching consent off closes the
  branch for new submissions immediately; what profiles display may lag by up to 30 s.
- An account is linked to its person by an administrator (the invite, the user pool, the Users page). A link a
  member found for themselves at first sign-in is pending until an admin confirms it, and only a confirmed
  link lets consent open a branch (see "Research scope and consent").
- Rule 1's "deceased child of an ancestor" is unchanged by the decisions on living people: it is about
  whose consent a branch needs, not about what may be recorded. A living brother or sister of an
  ancestor (and their line) is opened by rule 2.

**MCP and OAuth** (`src/mcp/`, `src/oauth/`; built to the MCP specification revision 2026-07-28, read in December 2026)
- *Protocol versions.* The server is "dual-era". A request whose `MCP-Protocol-Version` header is `2026-07-28` is
  served statelessly as that revision defines: `params._meta` must carry `io.modelcontextprotocol/protocolVersion`
  (equal to the header) and `io.modelcontextprotocol/clientCapabilities`; the `Mcp-Method` header must equal the
  method and, for `tools/call`, `Mcp-Name` must equal `params.name` (base64 sentinel form accepted). Disagreement
  → `400` with JSON-RPC `-32020`; missing `_meta` → `400` `-32602`; an unknown version → `400` `-32022` listing the
  supported versions; an unknown method → `404` `-32601`. Methods: `server/discover`, `tools/list`, `tools/call`
  (results carry `resultType: "complete"` and the server info in `_meta`; `tools/list` and `server/discover` carry
  `ttlMs: 3600000`, `cacheScope: "private"`). `ping`, `initialize` and `subscriptions/listen` do not exist there.
  A request with a `2025-…` header, or with no header and no modern `_meta`, gets the earlier behaviour:
  `initialize` (answers the requested version if it is `2025-11-25`, `2025-06-18` or `2025-03-26`, otherwise
  `2025-11-25`), `ping`, `tools/list`, `tools/call`, notifications → `202`. Nothing is remembered between
  requests in either era: no `Mcp-Session-Id` is issued and `initialize` is not required before other calls.
  Capabilities: `tools` only. JSON-RPC batches are refused (`400`, `-32600`); MCP removed them in 2025-06-18.
- *Arguments.* A tool's `inputSchema` is the only place that says how much it takes, and every call is held to it
  before the tool runs (`src/mcp/args.ts` `asCalled`, `fitting`): types, `maxLength`, `maxItems`, `enum`, ranges, what is
  required, no unknown names. (A read tool's arguments are read leniently first: a number past its range is the end of
  the range.) Every text has a `maxLength`; an object whose names are left open (a change, a record, a journey) holds
  each of its texts to the `maxLength` of its `additionalProperties` and its lists to 200. No pattern that takes more
  than linear time may run before a length check, here or in the routes: `test/slow-tools.test.ts` and
  `test/slow-routes.test.ts` send every text of every tool and every route a member can write to, taken from the
  lists of tools and routes, texts made to be slow.
- *Browsers.* `/mcp` accepts an `Origin` header only when it is the site's own origin (the transport spec's
  DNS-rebinding rule) and sends no CORS headers, so browser-based MCP clients on other origins cannot use it.
- *Tokens are for this server only.* Opaque tokens issued by this authorization server, accepted nowhere but
  `/mcp`. `resource` (RFC 8707), when a client sends it to `/oauth/authorize` or `/oauth/token`, must be
  `<siteOrigin>/mcp` (scheme and host case-insensitive; `invalid_target` otherwise). Any `scope` is accepted and
  `mcp` is what is granted.
- *Clients.* Public only: `token_endpoint_auth_method` is always `none`, a registration asking for anything
  else is registered as `none`, and a token request carrying a client secret or an `Authorization` header is
  `401 invalid_client`. Registered client ids are `mcp_…`; at most 500 exist; a registration nobody has approved
  on the consent page expires after 24 h, an approved one 90 days after its last use; when full, the oldest
  never-approved registrations make room, but never one younger than 15 minutes (someone may be connecting it
  right now) unless its address has more than 10 of them waiting: the youngest of the address with the most go first.
  A table full of younger or approved ones answers `429` with `Retry-After`. One address registers at most 15 an hour
  and 40 a day (`429` too). **Which address** (`core/caller.ts`): CloudFront sends the API a header, `x-fh-edge`, whose
  value only the stack and the function know (`EDGE_KEY`, the last part of the stack's id; CloudFront writes over one a
  viewer sends). With it, the address is the last entry of `X-Forwarded-For` that is not API Gateway's own peer: the one
  CloudFront saw, whatever the viewer wrote before it. Without it (a function that was given no key: one that has it refuses the request) it is only what API
  Gateway saw (`requestContext.http.sourceIp`), and no header is believed. An IPv6 address counts as its /64; kept is a
  hash. Registration documents over 8 kB are
  refused. A `client_id` that is an `https://` URL is a Client ID Metadata Document: the Lambda fetches it
  **only on behalf of a signed-in person** (never from the token or registration endpoints), over https port
  443, to public addresses only (for IPv6, global unicast only), without following redirects, at most 10 kB in 4 s, and caches a valid one for
  5 min–24 h. The Lambda therefore needs outbound internet access (it has it unless it is placed in a VPC
  without NAT; without it only registered clients work).
- *Redirect URIs.* `https://…`, or `http://` on `localhost`, `127.0.0.1`, `[::1]`; no fragments, credentials or
  wildcards; at most 10 per registration, 400 characters each. Custom schemes (`myapp://`) are refused.
  Matching is exact string comparison, except that the port of an `http` loopback redirect may differ (OAuth 2.1
  section 4.1.1 requires this for native apps). `redirect_uri` is optional at the token endpoint (OAuth 2.1
  clients omit it) and must match when sent.
- *Authorization responses* carry `iss` (RFC 9207) as well as `code`/`error` and `state`. Problems with the
  client or the redirect URI end on an error page (400), never in a redirect. So does any other error found
  before the person has approved anything (a bad `response_type`, no PKCE, a wrong `resource`, a request too
  long to remember): anyone may register an app, so redirecting would let a stranger's link to this site lead
  straight to the stranger's page. Two kinds of app are told by a redirect with `error`: one whose redirect URI
  is on the person's own device (loopback), and one the signed-in person has a connection with already. Deny is
  the person's own answer and goes back to the app (`access_denied`). After the consent form the
  answer is a `303` for an `https` redirect URI, but for an `http` loopback redirect URI it is a `200` page
  that moves on by itself (`<meta http-equiv="refresh">` plus a "Continue to the app" link): the site CSP's
  `upgrade-insecure-requests` makes browsers rewrite a form submission's redirects to `https`, which a native
  app listening on `http://127.0.0.1:<port>` would never receive.
- *The consent form* is protected by a one-time token (`OAUTHCSRF#…`, 10 min) bound to the signed-in person and
  to the exact request shown, by an `Origin`/`Sec-Fetch-Site` check, and by `SameSite=Lax` on `fh_id`. The
  consent and connected-apps pages contain no script, no `<style>` and no `style=""`; they link `/css/site.css`
  and use its `wrap`, `auth`, `auth-card`, `btn`, `btn quiet`, `btn small`, `actions`, `form`, `note`, `flash`
  and `h3` classes. They are sent with `Referrer-Policy: same-origin` (with `no-referrer` browsers post
  `Origin: null`, which is refused).
- *`fh_next`*: `HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=600`, value = base64url of the
  validated path and query. `GET /api/auth/next` returns it only if it is `/oauth/authorize?…` or
  `/oauth/connections`, and clears it.
- *Who an app says it is* (`oauth/sent-to.ts`). Registration is open and a name is whatever the app wrote, so a
  stranger's "Claude" looks like Claude's, and the link to the consent page is on the family's own domain. The address the
  code goes to is what can be relied on. It is one of four kinds: `known` (the exact host, and the beginning of the path, of
  a callback of an assistant the site has steps for: `KNOWN_CALLBACKS`, the one list, with how to add to it), `device`
  (loopback), `other`, and `unsure` (nothing on record). For `other` the consent page says in ordinary words that anyone
  can give an app any name, and Allow does not work until a box that names the host is ticked: the browser asks for it
  (`required`) and so does the server (`sure=yes`; without it the page comes back). The administrator right is not offered
  there. A client with a metadata document is treated the same: the document proves which host describes the app, and a
  stranger has a host as easily as a name. The redirect address is kept with the authorization and carried when it renews;
  the host is shown in both lists, in the question before the administrator right is turned on (for any address but a
  `known` or `device` one it is asked a second time, naming the host), before access is removed, in the emails and in the
  change log. For an authorization from before it was kept (`recorded: false`) it is worked out from the redirect URIs
  the client registered, the least trusted of them, while the client still exists.
- *Every new connection is told.* When an app exchanges its code, and when a personal token is made, the account is sent
  a security notice (`assistant-connected`, `token-created`), member or administrator, and the audit trail gets
  `assistant-connected` (`detail`: `connection` or `token`, and of an app `name`, `to` and `host`; never the rest of the
  address, nor a token's label; `connected` in `GET /api/admin/changes`). The email gives the app's name as its own claim,
  short and with figures and anything address-like taken out, and the host as a host.
- *Codes.* A code is consumed the moment it is presented, before the verifier, client and redirect URI are
  checked, so one wrong attempt spends it. Presenting a used code again revokes the tokens it produced.
- *Token service additions* (`core/tokens.ts`): `revokeOAuthGrant(sub, grantId)` and `listOAuthGrants(sub)`.
  `deps.fetchClientMetadata` (optional) replaces the metadata-document fetch in tests.
- *Logging.* `oauth_register`, `oauth_consent`, `oauth_token`, `oauth_code_replay`, `oauth_revoke`,
  `oauth_client_metadata`, `oauth_connection_removed`, `mcp`, `mcp_tool`, `mcp_error`: outcomes and tool names
  only; never tokens, codes, verifiers, form tokens, state, client names or URLs, tool arguments or results.

**KV port** (`src/ports.ts`): besides `get/put/delete/query/queryIndex` there is `update(pk, sk, attrs)`
(only if the item exists; `null` removes an attribute), `consume(pk, sk, {counter, max, expires, now, absent})`
(the invite counter: one conditional update) and `take(pk, sk)` (atomic get-and-delete, for one-time
codes such as OAuth authorization codes). Reads never return an item whose `ttl` has passed.


## Living people and children (supersedes earlier wording anywhere in this spec)

Family decisions, 24 Dec 2026: living relatives, **including children under 18**, are recorded and
shown in as much detail as the sources give, the same as the dead, provided they fall inside the
research bounds (direct lines without limit; first and second cousins of the two parents at the
root; further branches only when a member opens them). The API, the MCP tools and patches apply
**no** special restriction by age or by being alive: a person inside scope may be added, described
and pictured like anyone else, and every submission still waits for an admin.

The data keeps the flags `living: 1` and `minor: 1` only so the app can label people ("Living").
Where earlier sections say living people or minors appear "by name and place in the family only",
or that no one under 18 may be added, that no longer applies.

Two working limits remain, as practice rather than as code: research agents do not go looking on
the web for information about children (their details come from published obituaries that name them
and from what family members submit), and nobody's street address, phone number, or material from
people-search or social-media sites is stored.


## Unproven people, the map and the headline figures

People graded `lead` or `rejected`, and anyone reached only through a lead (`possible`), are left
out of the Places counts and the birth-events table (static build and API alike), and out of
`meta.earliestYear` and the generation count. `meta.earliestLeadYear` records how far the unproven
tier reaches, for the one sentence on the overview that says so. Year parsing accepts years from
100 to 2029, so medieval dates display; the birth-events table still treats a year before 1000 as
"no year".


## Help wanted: recommended next steps that need a person

Research keeps reaching points only a person can get past: a record behind a sign-in, a certificate
that must be ordered by post, a membership, a DNA test, an old album in a relative's attic, a
cemetery office to telephone. These are gathered into one ranked list that the site shows, that
members can take on and report back on, and that agents can read.

**Source file** `<workspace>/research/_actions.json` (written by research, read by the build):

```
{ "v": 1, "updated": "YYYY-MM-DD",
  "resources": [ { "id": "familysearch", "name": "FamilySearch", "kind": "free account|subscription|membership|archive|library|dna|government office",
      "cost": "Free" | "$… per month" (as stated on the provider's own page), "cost_checked": "YYYY-MM-DD", "url": "…",
      "what": "one or two sentences on what it holds for this family", "free_ways": ["public-library access …"],
      "how_to_start": ["step", "step"], "notes": "…" } ],
  "actions": [ { "id": "act-<short-slug>", "title": "Read Barzillai King's 1817 estate file",
      "kind": "sign-in-and-read|order-by-post|order-online|subscription|membership|dna|ask-family|visit-in-person|phone-or-email|free-online-retry",
      "question": "what this would settle, in one sentence",
      "settles": ["person ids"], "branches": ["branch"], "unlocks": "what follows if it comes back as hoped",
      "value": "decisive|high|medium|low", "value_why": "…",
      "resource": "resource id or null", "cost": "Free" | "$…", "time": "10 minutes" | "4–8 weeks by post",
      "who": "anyone|account holder|a descendant or next of kin|someone near <place>|a male-line Rowan",
      "steps": ["exact step-by-step instructions, with the collection name, film or certificate number, address"],
      "bring_back": ["what to record or scan, e.g. 'the names of the heirs exactly as written'"],
      "where": { "institution": "…", "url": "…", "address": "…", "phone": "…" },
      "checked": "YYYY-MM-DD", "checked_note": "what was confirmed on the provider's site and what was not",
      "src": [] } ] }
```

**Build** → `site/data/actions.json`: the same, with `settles` joined to names and relationship
labels, ids that no longer exist dropped (logged), and actions ordered by value then cost.

**State** (api mode, in the database): per action a status `open | taken | reported | done | set aside`,
who took it and when, and a thread of notes. A **report** on an action is an ordinary suggestion
(same validation, same research-scope consent gate, same admin approval before anything joins the
record) carrying `actionId`, the answers to the action's `bring_back` items, sources, and optional
attachments. Members may also propose a new action; an admin approves it before it is listed.

**Attachments**: scans and photographs (JPEG, PNG, TIFF, PDF; size-capped) uploaded by presigned request
to a quarantine prefix of the private data bucket, never served back from the site's own origin as
active content, visible only to the uploader and admins until approved. A picture is kept only as a copy
with no metadata (no camera, capture time or GPS position), made when the suggestion is sent; a PDF is
kept as it was sent.

**MCP**: `list_actions`, `get_action`, `take_action`, `report_action` (sources required), so a
relative's agent can pick up the steps an agent can do (`free-online-retry`, and
`sign-in-and-read` when its person is signed in) and report back for approval.

### Help wanted: what was built (the contract in detail)

**Build.** `tools/actions.ts` (`buildActions`, tested in `tools/actions.test.ts`), called from `tools/build.ts`.
`research/_actions.json` may be absent: the list is then empty and the file is still written. `FH_ACTIONS=<file>`
makes the build read another file instead (for example the sample family's: `sample/research/_actions.json`). In
`site/data/actions.json`: `settles` is `[{id,name,years,rel}]` (unknown ids dropped and logged in
`research/_merge-report.txt`, merged ids followed); unknown `branches`, `resource` ids and `src` entries are
dropped and logged (`src` holds built source numbers; `old:N` is accepted; cited numbers are kept in
`sources.json`); an unknown `kind` becomes `phone-or-email` and an unknown `value` `medium` (logged); an action
needs an id matching `act-[a-z0-9-]+` and a title; `where` is `null` when empty; links must be http(s). Order: by
`value` (decisive, high, medium, low), then by cost as far as it can be read (`Free` first, the first money
amount otherwise, a cost that states none last), then the order of the file.

**State and items** (`core/actions.ts`). The live state of the list is rows of `fh.document` (`kind`, `id`,
`body`); uploads are rows of `fh.attachment`; only the daily allowances expire by themselves and are in DynamoDB:

| Row | What |
|---|---|
| `action-state` / `<id>` | `{status:"open"|"reported"|"done"|"set aside", notes, reports, statusNote?, updated}` |
| `action-taken` / `<id>` | `{sub, name, at}`, created only if absent (one holder) |
| `action-edit` / `<id>` | `{fields:{…wording}, editedAt, editedBy}` |
| `action-note` / `<id>#<iso>#<random>` | `{text, by:{sub,name}, created}` |
| `action-proposal` / `<pid>` | a proposal `{id, status:"pending"|"approved"|"declined", action, why, by, created, decidedAt?, decidedBy?, note?}`; a decision updates it only while it is pending (one administrator wins) |
| a report | a suggestion whose `action_id` is the action: no pointer is kept |
| `fh.attachment` | `{id, s3_key, approved_s3_key?, name, content_type, bytes, uploaded_by, status:"new"|"attached"|"approved"|"rejected", suggestion_id?, expires_at?}`; one attached to nothing is forgotten after 2 days; `s3_key` is under `uploads/attached/` once a suggestion was sent with it |
| DynamoDB `RATE#<sub>`/`<what>#<yyyy-mm-dd>`, or `RATE#<key>`/`<what>#<seconds>#<n>` for another length of time | `{n, max, expires}` (ttl a day later): an allowance moved by one conditional write |

A few set-based queries give the whole list its state; it is cached for 10 s per Lambda instance and
re-read before every write. The **status** shown is `taken` when the stored status is `open` and someone holds
it, otherwise the stored one. In API responses an action carries `state: {status, takenBy?:{name, mine}, takenAt?,
notes, reports, statusNote?, updated?}`, `edited: true` when an admin has reworded it, and `proposedBy: <name>`
when a member proposed it. **Names only: no email address or account id of another person is ever returned.**
A report's or a re-check's decision `note` is returned to its sender and to administrators.

**Whose name.** Wherever a sender is named in something kept or sent (a family statement, the change log, a
suggestion, a set, a note, an email), it is the name the record has for the person their account is linked to: the
names on an account are the holder's to change. Only an account linked to nobody the site shows goes by them, and
then with "(name typed by the account holder)" after it (`core/author-name.ts`).

**Rules.**
- *Take*: allowed unless the action is done or set aside; one holder at a time (`409 already_taken` names the
  holder; taking what you hold is a no-op); 40 a day. *Release*: the holder or an admin (`403` otherwise).
- *Notes*: 1–2,000 characters, 60 a day per person; everyone signed in reads them; they are not part of the record.
- *Report*: `answers` is a list in the order of the action's `bring_back` (strings; an empty one skips the item),
  `details` anything else; at least one of the two. `personId`, when sent, must be one of the action's `settles`
  (default the first; an action about nobody is reported as kind `other` with no anchor). The service then calls
  `deps.suggestions.create` with kind `addition`, summary `Report: <title>`, the answers and details as text, the
  sources and the attachments: **the suggestion service's own rules decide** (sources required → `400
  invalid_suggestion`; research scope → `403 branch_closed`, for admins too; 50 pending per person; an admin
  approves before anything joins the record). On success the action's stored status becomes `reported` and the
  suggestion carries `actionId`, `actionTitle`, `answers:[{item,answer}]`, `reportNotes`. `409 action_closed` once
  the action is done or set aside. Approving a report does not close the action: an admin marks it done
  (`POST /api/admin/actions/{id}/status`; the review queue offers to do both at once). Reports are shown on the
  action to their author, to admins, and to everyone once approved.
- *Propose*: `{title (5–200), kind, question (5–600), settles?:[≤12 person ids], steps?, bring_back? (lists, or text
  with one per line; ≤20 × 600), cost?, time?, who?, unlocks?, where?:{institution,url,address,phone}, why?}`; at most
  10 pending per person. Approved, it joins the list as `act-m-<pid>` with the value the admin gives it (default
  `medium`), placed by that value after the built actions of the same value.
- *Admin*: status `done` / `set aside` (releases whoever held it) / `open` (reopen: back to `reported` when it has
  reports); the wording edit may change `title, kind, question, unlocks, value, value_why, cost, time, who,
  checked_note, steps, bring_back, where` and nothing else (`fields: null` returns to the built text).
- Error codes: `invalid_action`, `invalid_report`, `invalid_status`, `invalid_decision`, `invalid_upload`,
  `invalid_attachment` (400); `not_found`, `unknown_person` (404); `already_taken`, `action_closed`,
  `already_decided` (409); `too_large` (413); `too_many`, `too_many_pending`, `too_many_uploads` (429).

**Attachments** (`core/uploads.ts`).
- `POST /api/uploads {name, type, size}`: `type` is `image/jpeg`, `image/png`, `image/tiff` or `application/pdf`; `size` a whole
  number of bytes up to 15 MB (15 × 1024²); 30 uploads a day per person. The answer is a presigned `PUT` for
  `uploads/quarantine/<id>.<ext>` (the key never contains the file's name), valid 10 minutes, with **`Content-Type`
  and `Content-Length` among the signed headers**: S3 refuses a body of another type or another length, so the
  type list and the size cap hold without the file passing through the Lambda. The browser sends the file with
  `fetch` (no cookies), which is why the bucket has the CORS rule and `connect-src` names the bucket.
- A suggestion or a report names uploads under `attachments` (at most 10). Each must be the caller's own, attached
  to nothing else, and present in the bucket at the announced size (`HeadObject`); anything else is `400
  invalid_attachment`, with the same answer for someone else's upload as for one that does not exist.
- **Metadata is removed from pictures before anyone else can fetch them.** Once the checks pass, and before the
  suggestion is stored, every file leaves quarantine for `uploads/attached/<id>.<ext>`:
  - **JPEG, PNG and TIFF** go through the image function (`StripJob`, `core/images.ts` `stripMetadata`, sharp
    without `withMetadata`/`keep*`): decoded (failing on errors, at most 80 million pixels), turned upright by
    its orientation tag (which then goes), and written again in **the format it was announced as**, at **the
    same pixel dimensions**: JPEG at quality 95 without chroma subsampling (4:4:4), PNG and TIFF (LZW)
    losslessly, a multi-page TIFF with every page. Removed: **all EXIF** (camera, capture time, **GPS
    position**), XMP, IPTC, comments and PNG text, TIFF descriptive tags, and the colour profile (pixels are
    converted to sRGB). The name, extension and content type stay those of the upload and describe the bytes
    (a PNG sent as `.jpg` is written as JPEG). The original is then deleted in every stored version; the row's
    key and size become the clean copy's. The function may write only under `uploads/attached/` for this.
  - A picture that **cannot be rewritten** (corrupt, not the kind it claims, a multi-page TIFF with an
    orientation tag, too many pixels) is **never attached**: the suggestion is refused (`400
    invalid_attachment`, saying which file could not be read as a picture and why the site needs to), its
    original and its row are deleted. If the image function cannot be reached the answer is `503
    attachment_unavailable` and nothing is sent; the upload can be attached again.
  - **PDF** (the only other accepted type) is moved **unchanged**; nothing is removed from it. A PDF can carry
    metadata of its own (author, software, dates, XMP, and embedded photographs with their EXIF, GPS included);
    the site does not process PDFs: an admin opens every file before approving.
  - HEIC, WebP, GIF and AVIF are not accepted as attachments at all (`400 invalid_upload` at `POST /api/uploads`).
- `GET /api/uploads/{id}/file` → `302` to a five-minute presigned `GET` with `Content-Disposition: attachment`
  and the declared type: **nothing uploaded is ever rendered in the site's origin** (it is served from the S3
  origin, as a download). Allowed for the uploader and for admins (the file under `uploads/attached/`); for every
  signed-in relative once the suggestion is approved, and then only the copy made at approval. On approval the
  file is copied from `uploads/attached/` to `uploads/approved/<suggestion id>/<id>.<ext>`; a picture is copied
  only from its clean copy. One still in quarantine (sent before pictures were rewritten) is rewritten at
  approval; if that fails it is not copied (`attachment_copy_failed` in the log) and stays visible to its
  uploader and admins only. A rejected or undecided file stays private and expires with `uploads/attached/`
  after 180 days. An upload attached to nothing is forgotten after 2 days, and its file is deleted with the
  member's next upload or by the 3-day quarantine rule, whichever comes first. A story picture whose adding
  failed leaves its original in quarantine for those 3 days at most (a picture that could not be decoded is
  deleted at once).
- **Files an assistant names by their web address.** It has no browser to upload with, so `uploads.fetch` puts
  what is at an address into quarantine as an upload of the member it works for, and everything above holds
  from there: the same types, the same 15 MB, the same 30 a day, the same rewriting, the same waiting. There is
  no other way in.
  - *Where.* `update_person`: the op `picture-add {url, caption, page, credit, date?, place?, people?,
    asPortrait?}`, `pictures` beside a `fields` op whose `narrative` shows them, and `scans: [{url,
    description}]` on a record. `propose_story` and `update_story`: `pictures`. `propose_journey`,
    `report_action`, `report_recheck`: `scans`. `caption`, `page` and `credit` are required of an assistant;
    the site's own routes take `page` and `credit` too (`picture-add`, and `pictures` of a story), optional.
    They are `page_url` and `credit` of the `fh.media` row. A new picture of a text is `pictures: [{ref, …}]`,
    shown as `![caption](upload:<ref>)`; the ref becomes the upload's id before the text goes on.
  - *When.* Everything else in the call is checked first (`dry_run` stops there and fetches nothing), then all
    the files are fetched at the same time, at most 4 a call, then the set or the suggestion is written. All or
    nothing: one address that gives no file is a fault with its place in the call, and the other files are
    deleted (`uploads.forget`).
  - *What it is* is read from the first bytes (`fileTypeOf`: JPEG, PNG, TIFF, PDF), never from the
    `Content-Type` or the address. HTML, SVG, WebP and everything else are refused, with what to give instead.
  - *How* (the port `WebFetcher`; `core/web-fetch.ts`, and `memory/web.ts` for tests and the local server): https
    on port 443, no user name or password, no address written as a number, no private name; the name is resolved
    once, by the connection, and every address it resolves to must be public (`core/public-address.ts`, the
    guard the client metadata documents share), so nothing can answer differently between the check and the
    connection; a redirect is looked at like a first address, at most 3; no cookies, credentials or Referer, and
    a client name that names nobody; it stops at 15 MB and at 8 seconds, redirects included.
  - *Time.* A file has 8 s to arrive; all of them have to be fetched and rewritten within 20 s of the start
    (`FILES_MS`; a picture the image function has not finished by then is refused as too large). The function has
    29 s and the gateway 30.
  - *Who decides.* Always a person on the site: an administrator's assistant cannot put a picture up at once,
    a record with a scan waits where one without would apply, and `decide_review` answers `needs_person` for
    both. Everyone named in `people` must be in research scope.
  - *How long an address may be.* 500 characters (`MAX_ADDRESS`; `400 invalid_file`): an address tells whoever runs
    the site it names what is written in it, and may be one that a text made the assistant put together.
  - *A record of every fetch.* Every address the server asks is in the change log before it is asked, failures included: table
    `web-file`, action `web-file-fetched`, the member's account, `rowId` the host and never the path or query, and
    `fetch: {outcome, via: 'assistant', from?}` in `GET /api/admin/changes`. `from` is there when the address led on to
    another site and that one answered: its host, and nothing else of the address. `outcome` is `fetched`, or the code of the
    fault (`fetch_status`, `fetch_timeout`, `wrong_file_type`, …), or `asked` when the server was stopped before it
    knew. `GET /api/admin/audit` leaves them out. A page cited as a source is fetched later, for its copy, by a function
    that may not write there: the entry is made when the source is, action `web-copy-wanted`, the account that cited it,
    `rowId` the host, `fetch: {outcome: 'to-copy' | 'over-allowance', via: 'assistant' | 'site'}`. `GET /api/admin/source-copies` says how
    it went.
  - *Log.* `web_file_fetched {type, size, scan}`, `web_file_refused {code, scan}`: never an address, a host or a word
    of what was sent.
  - *Hints.* Every tool that takes a web address anywhere (a source, a picture, a scan, a picture's page) is listed
    with `openWorldHint: true`, so that a client can ask before it is called.
- Attachments stored before this (none on the live site): `scripts/strip-attachment-metadata.ts` (`--dry-run`
  first) rewrites the pictures under `uploads/approved/`, `uploads/attached/` and `sources/scan-*` that still
  carry metadata in the same way, deletes their older versions, and leaves clean ones alone (see `docs/deploy.md`).
- The stored file name is reduced to letters, digits, spaces and `_ ( ) -` with the extension its type implies.
- **Removing for good (admin).** `POST /api/admin/uploads/{id}/remove {reason}` → `{removed:{id, suggestionId?, versions}}`
  deletes one attached file: every stored version of the stored object (attached or, for an unsent upload,
  quarantine) and of its approved copy
  (`BlobStore.remove`: `ListObjectVersions` for exactly that key, then `DeleteObjects` by version id, delete markers
  included, because the bucket is versioned and a plain delete would keep the bytes), then its `fh.attachment` row, then takes
  it off its suggestion (`attachments` shrinks, `attachmentsRemoved` counts). `POST /api/admin/suggestions/{id}/remove
  {reason}` → `{removed:{id, attachments, versions, changeKept}}` does that for every attachment and then deletes the
  attachment rows and the suggestion (reports on an action or a wall are found through the suggestion, so they go
  with it). Files go first, so a failure part-way leaves the suggestion in the queue and the removal can be asked
  for again. A change an approval already made to the tree is a change-log entry of its own and stays (`changeKept:true`).
  `reason` is required (`400 reason_required`, ≤ 500 characters); `404 not_found`; `403` for anyone but an admin.
  A link signed earlier stops working at once, since there is no object left behind it (links last five minutes anyway).
  Each removal writes an audit entry (a row of `fh.change_log` without content) `{at, by, action:"suggestion-removed"|"attachment-removed"|"two-factor-reset" (written by the admin reset of a member's second factor, with an empty reason),
  target, reason, detail}`: who, when, what kind of thing and why; `detail` holds only counts and the status, never a
  name, a title or text. `GET /api/admin/audit?month=yyyy-mm` → `{entries}` (newest first, admin only). The API role
  gained `s3:DeleteObject` and `s3:DeleteObjectVersion` on `uploads/*` for this, and nothing wider. In the admin
  queue every suggestion card has a "Remove for good" disclosure (what to remove, a reason, a confirmation).
- Not done: no virus scan, and for a PDF no check that the bytes are the declared type beyond S3's signed
  `Content-Type` (a picture is decoded and rewritten in its declared format, so it is what it claims);
  the mitigation is that files are only ever downloaded, never shown, and an admin opens them before approving.

**Web.** *Help wanted* is a first-row nav item in both modes. The list leads with "What would settle the most"
(decisive and high), then "Also worth doing"; filters: kind, branch, who can do it (grouped: anyone, someone with
an account, a descendant or next of kin, someone nearby, a particular line, someone in particular) and, in api
mode, status (default "Still to do"). A card shows the kind and value, the question, who it concerns (linked),
cost, time, who can do it, and a disclosure with the numbered steps, what to bring back and where; in api mode
"I'll take this". The action's own page (`#help-<id>`) has everything open, the resource it uses, and in api mode
the state line, notes, "Report what you found" (one field per `bring_back` item, sources, attachments, the
research-scope check, and the sentence "An administrator reviews every report before anything joins the family
record"), the reports so far, and for admins the status buttons and the wording editor. `#help-new` is "Suggest
something we should do". "Resources" explains each subscription, archive and test: what it holds for this family,
its cost "as checked on" the stated date, the free ways in and how to start. A profile shows "What would help"
(the open actions that settle that person); the overview shows the top three. The admin review queue lists
proposed actions above the suggestions, and shows a report's answers and attachments. The ordinary Suggest form
takes attachments too. Static mode: the same list, pages and resources, read-only, with a line saying reports are
made on the family site. Dates written as `YYYY-MM-DD` are shown as written, not shifted by the reader's time zone.

**MCP.** `list_actions`, `get_action` (with `scope`: whether each person it concerns is open for research),
`take_action` (`release: true` hands it back), `report_action` (`deps.actions.report(..., {via:"mcp"})`: the same
service, so sources are required and the scope rule holds; `attachments` are upload ids the family member made on
the site, whose report form shows each file's reference). The descriptions and the topic `actions` of `get_help` say which
kinds an assistant can do itself (`free-online-retry`; `sign-in-and-read` when its person is signed in), that
every other kind needs the person, that nothing may be reported that was not done, and that every report waits
for an administrator. An assistant cannot upload files, approve, set a status or edit an action.



## Where the trail stops: a file for every end of line

Every person at the top of a line (no known parents) has a file recording what is known, where and
when they lived, which records exist for that place and time, exactly what has been searched and
with what result (including "nothing found"), what has not been searched yet, a verdict, and a short
re-check list, so that when new material comes online a check takes minutes and can lead straight
into deeper work. The shape is defined in `<workspace>/research/_walls-brief.md`.

**Source files** `<workspace>/research/_walls/<list>.json` (eight lists, ~366 people; written by
research; `targets-*.json` in the same folder are work lists, not data).

**Build** → `site/data/walls.json`: one entry per person (joined to name, years, relationship,
grade, branch and the children through whom the family descends; unknown ids dropped and logged;
if two lists name the same person the later `last_checked` wins), verdict normalised to
`open-good | open-offline | cold-silent | cold-lost | unplaced`, counts by verdict and by branch,
and `stale` when `last_checked` is more than 180 days before the build date.

**Site**: a "Where the trail stops" view listing walls by branch and place with verdict filters and
a "not checked for six months" filter; each opens to the full file. On a profile whose person is a
wall, a block "The trail stops here" with the verdict, the searches made and what would help, linked
to matching Help-wanted actions (same person in `settles`). On the overview, one line: how many
lines end, and how many are still open.

**Re-checks**: `tools/recheck.ts` prints the re-check queue (every `recheck` item, oldest
`last_checked` first, optionally filtered by list, verdict or age) as JSON for an agent to run, and
`--mark <person_id> --result "..."` appends a dated entry to that person's `searched` list and bumps
`last_checked`. In api mode a member or their agent can report the result of a re-check as an
ordinary suggestion carrying `wallId`; MCP tools `list_walls`, `get_wall`, `report_recheck`.

### Where the trail stops: what was built (the contract in detail)

**Build.** `tools/walls.ts` (`readLists`, `buildWalls`; tested in `tools/walls.test.ts`), called from
`tools/build.ts`. Every `research/_walls/*.json` except `targets-*.json` is read; a file that is absent, empty,
half-written (not yet complete JSON) or without a `walls` list is skipped with a line in
`research/_merge-report.txt` and picked up by the next build. `FH_WALLS=<folder>` reads another folder instead
(for example `sample/research/_walls/`). `site/data/walls.json` is
`{v, built, lists:[{list, updated, walls}], counts:{total, open, stale, verdict:{…five ids}, branch:{id:n}}, walls:[…]}`;
`meta.json` carries `walls: {total, open}` for the overview line. One wall:

`{id (the person's id), list, name, years, rel, status, group, gen?, possible?, via:[{id,name}], known,
where:{place, from, to, then, now, placed}, area, records:[{record, covers, held_by, access, url, note}],
searched:[{date, where, how, url, result, found, by}], not_yet:[{record, why, access, where}],
candidates:[{name, why, grade:"lead"}], verdict, verdict_why, recheck:[{what, url, news_would_be}], added:[…],
last_checked, stale?:1}`

- `name`, `years`, `rel`, `status` (the grade) and `group` (the branch) come from the record; `via` is the
  children through whom the family descends (the person's children who are themselves on a direct or possible
  line; all recorded children when none is). An unknown `person_id` is dropped and logged; merged ids are followed.
- When two lists name the same person, the entry with the later `last_checked` is kept (logged).
- `verdict` is one of `open-good | open-offline | cold-silent | cold-lost | unplaced`, read from the brief's
  wording; a missing or unrecognised verdict is logged and shown as `unplaced` when `placed` is false and
  `open-offline` otherwise. `counts.open` counts the two `open-…` verdicts.
- `access` is `free online | sign-in | subscription | film or archive only | lost | unknown`; a search's `result`
  is `found | nothing | partial | blocked | sign-in | not online`. **`nothing` is a result**: it is shown as
  "Nothing found", in the log, with its date. `searched` is in date order. Links must be http(s).
- **A candidate's grade is always `lead`**, whatever the file says: nobody in `candidates` is a proven parent.
- `area` is the modern region of `where.now` (else `where.place`) from `tools/places.ts` ("Pennsylvania", "Lower
  Saxony, Germany"), "Not placed" when the person cannot be placed, "Elsewhere" when the text names no region.
- `last_checked` falls back to the latest search date; `stale: 1` when it is more than 180 days before the
  build date, or missing. Walls are ordered by branch, then area, then place, then generation.

**`tools/recheck.ts`.** `npx tsx tools/recheck.ts [--list L] [--verdict V] [--older-than DAYS] [--person ID] [--limit N]`
prints the queue as JSON, the wall checked longest ago first: `[{person_id, name, list, verdict, last_checked,
days_since, item, what, url, news_would_be}]`. `--mark <person_id> --result "…" [--outcome …] [--item N] [--where]
[--how] [--url] [--date]` appends `{date, where, how, url, result, found, by:"re-check"}` to that person's
`searched` and moves `last_checked` forward (never back). Without `--outcome` the entry is `nothing` when the
text begins "nothing", "still nothing" or "no ", else `found`; `--item` takes the place and link from that
re-check item. When a person is in two lists the one last checked is written. **It is the only tool that writes
research files, and only inside the walls folder** (`research/_walls`, or `FH_WALLS`): one list file at a time,
through a temporary file renamed into place, keeping the file's indentation, and never a file that is not
complete JSON (it refuses and says so). Tested in `tools/walls.test.ts`, on temporary folders.

**API** (`core/walls.ts`). The list is brief: `{id, name, years, rel, status, group, gen?, possible?, area, place,
verdict, last_checked, stale?, searched, nothing, recheck}` (the last three are counts), in the built order;
`counts` describe every wall whatever the filter; `limit` default 500, max 1,000. The snapshot keeps only walls
whose person is still in the record, names them as the record does now and recounts. One wall is the whole file
plus `actions` (the open help-wanted actions with that person in `settles`) and `reports`.
**A re-check report is an ordinary suggestion**: `POST /api/walls/{personId}/recheck` takes `item` (the number of
one of the wall's re-check items, optional), `outcome` (a search result, default `nothing`), `result` (3–3,000
characters, required), `details`, `sources` and `attachments`, and calls `deps.suggestions.create` anchored on
that person (kind `addition` for `found`/`partial`, else `other`; summary "Re-check of <name>: still nothing"), so
sources are required (`400 invalid_suggestion`), the research-scope gate applies with no bypass (`403
branch_closed`), and an admin approves it. The suggestion carries `wallId`, `recheck: {what?, url?, outcome, result}`
and `reportNotes`; its `wall_id` lists it on the wall (to its author, to
admins, and to everyone once approved). Other refusals: `404 not_found` (no wall), `400 invalid_recheck`.
Approval does not change the built file: approved re-checks come down with the export of the `suggestion` table
(`npx tsx scripts/db-export.ts --to <private dir>`), and research logs each with `tools/recheck.ts --mark`.

**Web.** "Where the trail stops" is in the **More** menu (the "Open questions" page that stood beside it has been
taken out, and its address leads here). The list
groups walls by branch, then by area; verdict chips with counts filter by verdict; further filters: branch,
"Open only", "Not checked for six months"; a row shows name, years and relationship, place, verdict, how many
searches are logged and how many found nothing, and when it was last checked. A wall's page (`#wall-<person id>`)
shows the verdict and why, what is known, where and when (or that the person cannot be placed), the children the
family descends through, the records that exist with how each can be reached, the search log as a dated table
(newest first, "Nothing found" shown as plainly as a find), what has not been searched, the candidates (each
marked "Lead only"), the re-check list, and the help-wanted actions for the same person; an action's page links
back to the wall. In api mode each re-check item has "I have checked this again", which opens the report form
with that item chosen and the page searched filled in as the source; the form says an administrator reviews it.
A profile whose person is a wall shows "The trail stops here" (verdict, searches made, what would help: the
matching help-wanted actions and the first records not yet searched) in place of the plain "What would help"
block. The overview says how many lines end and how many are still open. Static mode: all of it, read-only.

**MCP.** `list_walls`, `get_wall` (the file, with `scope`, the matching actions and the re-check reports) and
`report_recheck` (`deps.walls.report(..., {via:"mcp"})`). The descriptions and the topic `walls` of `get_help` say that
re-running a wall's re-check items and reporting "still nothing" is useful and expected, that a search logged as
"nothing" was made and must not be treated as untried, that candidates are leads and never parents, and that a
login, payment or human-verification page is reported as `sign-in` or `blocked`, not worked around.

## Searched before (owner, 28 Dec 2026)

Where somebody looked for a person and found nothing, or only what the record has already, is kept so that nobody looks there again.
Server: `core/searches.ts` (what a search is, who may report one, how it is shown), `db/searches.ts` (its rows), `mcp/searches.ts`,
`routes/searches.ts`. Web: `web/src/searches.ts`, the dialog in `send-dialog.ts`. Table `fh.record_search` (migration 022, its index 023).
Tests: `test/searches.test.ts`, `web/src/searches.test.ts`.

- **It applies at once, whoever reports it.** A search that found nothing states no fact about the family, so there is nothing to
  review and no source to ask for: the place searched is its source. That holds for an assistant without the right to make changes, and
  under `memberChanges: "approve-first"`. It is in the change log (`record_search`; `member`, `assistant`), and the number of new
  changes an administrator is shown leaves it out.
- **It never carries a finding.** `result` is `nothing` or `nothing new`. `found` and `partial` are refused (`400 found_something`) with
  where a finding goes; a search that could not be made (blocked, a sign-in) is none (`400 invalid_search`).
- **Who**: an assistant within research scope (`403 branch_closed`), as for every finding; by hand a member an administrator has confirmed,
  on any page, and anybody on their own (`403 link_unconfirmed`). `SEARCHES_PER_DAY` for one account, by hand and by assistant together
  (`429 too_many_searches`), beside the allowances of findings.
- **The same search is one row**: the same person, place and terms, whatever the capitals, accents, marks and the order of the terms
  (`searchKey`). Reported again it counts one more, takes the later day and that report's words, and the answer says `before: {times, last}`.
- **Taking one out**: an administrator takes out all of it, a member their own reports (the row goes with the last). What the change log
  kept of the words goes too.
- **With the file of an end of line.** The file is the research's and comes with the workspace: nothing here writes into it. Both
  are read together (`trailOf`): `get_person` (`searchedBefore`), `get_wall` (`searched`), `list_walls`, `list_under_researched`, `GET /api/walls`
  and the person's page count and show a search whichever has it, once where both do. A re-check (`report_recheck`) is shown
  to whoever may see that report until the file has been gone over since.
- **What is hidden is not told**: a search whose words name a hidden person, or say what a hidden field of this person says (its value, the rival ones, and
  what it said before it was changed on the site), is left out for everybody, and not counted. It goes for good when that is removed for good.
- **An address** is kept as given and never opened. Logs have counts, never words.
- It goes with the person, follows a merge (the same search of both becomes one), and outlives the account ("A member").
- **Before migration 022** reads say `ready: false` and nothing was searched; a report is answered `503 being_updated`.
- **Web**: "What has been searched" on a person's page, after "Where the trail stops" and "Help wanted": nothing when there is none, folded to one line when
  there are more than three. "I looked somewhere and found nothing" there, and "A search that found nothing" under "Add to this page", open one dialog.

## What is weakest on a page (owner, 28 Dec 2026)

`list_weak_points` names, for one person, each statement of the page that needs a source: `core/weak.ts`, `mcp/weak.ts`; test
`test/weak-points.test.ts`. Read-only. It judges nothing by itself: the statements are those of `ProfileEditService.get`, so what is hidden is not there.

| Code | The statement |
|---|---|
| `records-disagree` | has a rival value on record that nobody has turned down |
| `quote-not-found` | was last changed with a quotation that was not on its page (`core/source-checks.ts`) |
| `no-source` | has no source, and neither has the page (a link: neither person's entry) |
| `weak-source` | rests only on weak sources (`weakSources` in `core/cited.ts`, the list behind `ceilingOf`) |
| `not-named` | has no source of its own; the page as a whole, or the entries of the two people of a link, cite some (`maybeIn`) |

The name and the parents come first, then birth, marriage, death and burial, the children, and the life; of one kind, the weakest first. Each
has what it says, why, its sources, the searches made for it, and `fix`: the change of `update_person` that puts a source on it. There is no `fix`
where a change of it waits, the member may not change the page, or the branch of the person (or of the one at the other end of a link) is closed.

**A source for what stands.** A change that sends a statement back as it is, with a source it does not have, adds that source and changes
nothing else. It was so for a line of the life and a family link; it is now for the name, sex, birth, death and burial (`sourcedAsItIs`), a
journey, a military service record, and a name that is on the page already (`name-add`). A line keeps how sure the record is of it. Nothing is changed
(`nothing_changes`) when the source is cited for it already, or none is sent. The change is worded "A source for what stands."



## Two-factor sign-in and invites (supersedes earlier wording anywhere in this spec)

### Only administrators invite

- **The rule.** Nobody joins without an invite, and only an administrator can make one. The three invite routes
  are `adminOnly` (`403` for a signed-in member, `401` signed out) and no other route creates, lists,
  extends or revokes an invite. An administrator who has let an assistant act with their rights may also have it
  invite one named person at a time (at most ten a day), list and revoke invites ("Change sets, and what an assistant
  may do"). And the only registration route is `POST /api/auth/register`, which needs an
  unused invite. Tests: `test/e2e.test.ts` "only administrators invite", `test/invites.test.ts`.
- **An invite is for one named person in the tree**, works once and expires: `expiresDays` is required, a whole
  number from 1 to 30. The admin picks the person (in the record, living, not a child, without an account); the
  code and a link (`/invite#<code>`: the code is in the fragment, which is not sent to any server; links of the
  older form `/#register-<code>` still work) are shown when it is made. The list shows, per invite: the person, and whether
  it is unused, used (by which email, when), expired or revoked.
- **The link can be copied again while it works.** `GET /api/admin/invites` gives the `code` of an invite that is `unused`, or `open` with a
  place left (`linkOf` in `core/invites.ts`), and the list has **Copy link** beside it; where the browser will not write to the clipboard
  the link is shown to be copied by hand. Never for an invite the site emailed (**Send again** is for that), never for one that is used, full,
  expired or revoked, and never to an assistant: `list_invites` and `create_invite` have no code in them. An invite from before migration 024
  has no code kept and no button, and its row says why (one an assistant made then keeps **Get the link**, which makes a new link once). Tests:
  `test/invite-link-again.test.ts`.
- **Or an invite is for a group** (`{kind:"group", label, expiresDays, maxUses?}`): a label ("Alder cousins"),
  the same required expiry of 1 to 30 days, and a number of places, 1 to 50 (10 when left out). Each
  registration takes a place (one conditional `UPDATE … SET uses = uses + 1 WHERE … AND uses < max_uses` in the
  registration's transaction, so two racing for the last place cannot both have it) until the link expires, is
  revoked or is full; an email that already has an account takes no place, and an abandoned registration (its
  code never entered) gives its place back when it is replaced. The list shows its label,
  expiry, places used of the total and who joined (email, and the person once settled or claimed). Revoking it
  stops the link; the accounts made with it stay. Every failure, unknown, full, expired or revoked, is the same
  `400 invite_invalid` "That invite code is not valid or has expired. …"; nothing is looked up before registration
  is submitted.
- **"This is me" lets them in at once.** An account made with a group link is unlinked. At its first sign-in its member searches for
  themselves, and "Yes, this is me" links the account to that person, `self-confirmed` and settled: the setup goes on with the record
  open, and until an administrator has looked they are who they say they are. The same holds for an account made in the user pool
  without a person, and for one invited as somebody it says it is not. So **anyone who holds a group link and names a living
  relative without an account is let in as that person until an administrator looks**: what limits it are the link's places
  and its expiry, and the page that makes one says so. The administrators get one notice (`identity-self-confirmed`; nothing is
  emailed), and what was said is kept as an `fh.identity_request` (`details.claim`, status `approved`, `decided_by` the account
  itself). A person who has an account cannot be claimed (`409 person_taken`, without saying whose it is), nor one who is hidden.
- **What such a member may do before an administrator has confirmed them** (`linkStatus: "pending"`; the owner, 28 Dec 2026: "Own page only,
  hide the edit button from them until approved"). They change their own page by hand, at once: facts, names, homes, events, work, life story,
  pictures, portrait. Nobody else's page, no family link, no new person, no name on a picture, no story, journey or record of others: `403
  link_unconfirmed`, and the web app draws no control for it. Nobody asks them to agree to a change, and their consent to research opens no
  branch. They read the record as any member does, and may send share links, connect an assistant (held to their own page as they are), and write
  words to an administrator.
- **What an administrator says of them**, on the Identity page, which lists each with who they say they are and how much they
  have added (`POST /api/admin/users/{sub}/link`, "Accounts" below):
  - *"Yes, that is them"*: the link is `confirmed`. What they added stays, and from then on they change any page.
  - *"They are someone else"*, in the tree or added to it as a new person: the link moves, and everything they added that no
    administrator has approved moves with it in the same transaction, and is there as what somebody who waited added is once they are linked
    ("While somebody waits"): shown at once, or waiting under `approve-first`; what was turned down moves too, turned down still. What was approved stays on the
    first person's page, as do changes to that page they had asked for; the answer counts both (`left`). Put on somebody already in the
    tree they are asked "Is this you?" once; added as a new person they are not, and the record stays open to them.
  - *"Not them"*: the link goes, with the sessions and tokens that could read the record. In the same transaction what nobody approved is
    theirs again on a provisional person, the claim is declined, and a request to be added is made for them (`details.notThem`):
    they are told that they were not matched with that entry, and asked how they are related. Unlinking such an account on the Accounts page is the same.
  The steps of the setup they had done, and their answer about research, stay theirs each time. Of two such answers at once one holds: the other is
  `409 link_changed` or `409 already_decided`. Tests: `test/claims.test.ts`.
- **What they say about themselves reaches their page** (`core/own-details.ts`), at once, as their own change: when an account links itself to
  somebody who is in the record (a claim, or one made earlier that opens), in the same transaction, from what they looked for themselves with; and
  whenever a linked member saves their names (`PATCH /api/me`: "Your details" of the setup, and the account page). It is written by the page editor's planner
  (`planProfileChange`, on "I know this myself"), so it is cited to their family statement, is in the change log under their account
  (reason "What they said about themselves on signing up"), and can be undone there.
  - *Surname.* One that differs from the page's becomes the surname. The page's becomes the surname at birth where none is on record, with its middle
    names; one on record stays, unless they gave another. Who looked for themselves under the name the tree has, and has another family
    name on their account (with the same first name), goes by that one.
  - *First name.* It fills an empty one or an initial. Another spelling becomes theirs, and the name as it was is kept as "also known as". A short form, or another
    name altogether, is only added as "also known as". Middle names are added where there are none, and never taken out.
  - *Date of birth* (a claim's). It fills an empty one and completes a year. In place of another date, that one is kept beside it as a rival value
    (`alternate_fact`), as a year is that is completed. A bare year changes nothing about a date of that year.
  - The parent's name of the search is written nowhere. What the editor refuses (a hidden field, a name past its length) is left out, and never stands in the way.
  - *"Not them"*, *"They are someone else"* and unlinking put the page back in the same transaction, sources of the name and the date
    included, and the log shows both. What somebody else has changed since stays as they left it. A confirmed link keeps it all.
  Everything else they changed by hand on that page since the account was linked to it is taken back in the same transaction too (the change-log entries
  marked `detail.member`, newest first, at most 300), except where somebody else has changed it since; what they had added in My story is
  theirs again, unseen. Tests: `test/hand.test.ts`, `test/own-details.test.ts`, whose last one walks a whole
  sign-up and says who sees what.
- **Whoever is not in the tree adds themselves, through a relative who is** (`core/joining.ts`; rule (c) of `core/setup.ts`), and is in at
  once like a claimant. An account does it once, ever.
  - *The relative.* They say what that person is to them (`parent`; `spouse`: a husband, wife or partner; `grandparent`;
    `uncle-aunt`) and give a first name and a surname; a year of birth and a parent's name are optional, and rank. At most three
    cards: name, years of birth and death, the parents' names. The dead and those with an account are found; a child, somebody hidden,
    and somebody born too long ago to be that to anyone living are not. A name counts as in the search for oneself (close is
    enough), with every other name on record and the surname of a husband or wife. 6 searches a day, of their own. The handles are of
    this search alone: `claim` does not take one, and this does not take one of `claim`'s.
  - *The parent in between*, for a grandparent (their children) and an uncle or aunt (their brothers and sisters, and those of their
    husband or wife): chosen from the list, or named when not listed, and then made with them, as a child of the
    grandparent, or of the parents of the uncle, the aunt or the one they married (whose brother or sister it is, they say).
    One who is named and is on the list under that very name is that one.
  - *Not placed.* When that uncle's or aunt's parents are not in the record there is nothing to tie a new parent to. Nobody is
    invented: the newcomer is made, tied to nobody, and let in, and the Identity page says whose niece or nephew they are and what their parent is
    called.
  - *Somebody of the same name* who is living and no child, or a would-be brother, sister or partner of the relative with nearly the same first name,
    is put to them first: "Is one of these you?" is the claim above. "No, I am someone else" goes on, and the Identity page names whoever has that very name.
  - *One transaction* makes the person (and the parent), their links or partnership, links the account (`self-confirmed`, settled),
    answers a request of theirs that waits, puts what they had added meanwhile on the person, and keeps what they said in an answered
    `fh.identity_request` (`details.claim`, `details.join`: `core/join.ts`). One notice (`identity-self-confirmed`, `added: true`).
    If any of it fails there is nothing of it.
  - *Seen, and marked.* They are in the record for everybody from then on, shown as any living person is, graded `probable` with
    the evidence "Added by themselves when they joined."; so are the parent they named, the links and the partnership. A mark of its own says that nobody has
    confirmed them: a page of `fh.document` (kind `unconfirmed`, under the person's id; no migration), which the loader (`db/tree-store.ts`) reads. What is served then
    has `unconfirmed`: `"self"` on them, `"named"` on that parent, `true` on both sides' entry in `unions`. It stays when the account is removed, and is shown no more once an
    administrator has confirmed the account or given the person another grade on their page. The app says it wherever a person's grade is shown ("Added themselves · not yet confirmed", "Named by a new member · not yet
    confirmed": the profile, the People list, a card in the tree), under the name on every chip in a page's Family part, and on Home's tree, which draws
    them in every record though they are `probable` (`sureOf`). An assistant reads it as `unconfirmed`, in a sentence.
  - *What they may do* is what a claimant may, below. Naming a relative gives nothing over that relative's page: no change, no approval, no consent.
  - *What an administrator says*, on the Identity page, each all or nothing: *"Yes, that is them"* confirms the link, and the mark goes, from the parent they came through
    as well: whatever came with them and is still `probable` is `confirmed`. *"They are someone else"*, somebody in the tree: the account moves there with all
    it has added, approved or not (shown there at once, or waiting under `approve-first`: "While somebody waits"); what others tied to the entry (pictures, children, a marriage) goes to that person too; the entry goes for
    good, and the parent named with it, unless anybody else hangs on that one or an administrator has graded it since. Nothing they had said of themselves is written on the
    person. *"Not them"*: the entry goes in the same way, everything they entered is theirs again on a provisional person, and they wait with
    a request (`details.notThem.added: {relation, relative}`): told that they could not be placed there, and asked how they are related.
    The connection may be corrected on their page like any other before or after; what an administrator put there keeps its grade.
    An entry another person was merged into is not theirs alone any more: it has no mark and is never taken out. An assistant does not
    unlink such an account (`403 needs_person`), for that takes a person out of the record.
  - Whoever can name nobody writes to the administrators in words (`request`), and may still add themselves while that waits. An
    account an administrator has said no to has that note only. An administrator without a person adds themselves without a relative (`add`).
  Tests: `test/joining.test.ts`, `test/hidden.test.ts`; the pages: `web/src/setup-join.test.ts`.
- **A claim that waits though its account may link itself** (from when a group link's did) is carried out by `GET /api/setup`, which the
  page asks for on every visit and at "Check again": linked as above, with all they had added, the request answered by the member
  themselves, and its notice replaced. If the person has an account by then, or is not in the record, the request is closed by the
  account itself (`declined`, `details.fell: "taken" | "gone"`), which counts for nothing against it: they are told, and search again with
  everything kept. An administrator who approves it first links it, confirmed.
- **While somebody waits** (`core/waiting.ts`). An account linked to nobody, with a pending `fh.identity_request` of either
  kind, does the rest of the setup about itself. Its names and its answer about research are kept on the account; its homes,
  events and pictures on a **provisional person**: a row of `fh.person` with the id `waiting <account id>`, hidden from the
  first moment. The space makes it an id no route or tool takes (`isId`), nothing un-hides it, and it is in no list of
  hidden people, no contribution queue, no change log and no notice; the towns it names are no `fh.place` rows. It is made by
  the request, or by the first entry when the request is older. The router opens these routes to such an account
  (`WAITING`), and no others beside `/api/me`, `/api/auth/*` and `/api/setup*`: `PATCH /api/me`, `GET /api/me/story`, the writes of
  `/api/me/story/events` and `/api/me/story/pictures`, `GET /api/story/pictures/{id}/file` (its own pictures only) and
  `POST /api/uploads` (JPEG and PNG only; the image function looks at the first bytes too, and opens nothing else for such an account). Its names
  count as changes of the day (`429 too_many_changes`). Nobody can be named in its pictures (`403 identity_required`), whether or not they are in the record.
  *Linked*, by whatever way, all of it goes to that person in the same transaction, contributor and origin kept; the provisional row is gone,
  the entries are in the change log from then on, and the steps they did stay done. What becomes of them goes by `memberChanges`:
  - `at-once` (the default): each is what an entry the member adds by hand is. It is `review: "approved"`, in a contribution its member has
    decided themselves (nobody's queue, no notice), its line in the change log is marked `detail.member` (not an administrator's account) and can be
    undone there, and the family sees it at once (the record's version moves). A portrait takes the place of an earlier one of theirs. A picture
    waits all the same, `pending` in the contributions queue for an administrator, when it names somebody else who has an account, and when it names
    anybody else while the link is the member's own word (whoever waits can name nobody: only a picture that was sent by a member and taken back has names in it).
  - `approve-first`: all of it waits there (`review = 'pending'`), as one contribution in the queue, announced by a notice.

  A link that is confirmed on the person the account is on already (Accounts, "set" to the same person) moves nothing to the family's view:
  what waited there goes on waiting.

  **An administrator's "no" goes with the entry.** A declined contribution moves with the account, to a provisional person and to whoever
  it is linked to next, as it is: `declined`, with its note, its entries `pending`. Nobody but its member and the administrators sees them;
  the member has them in My story, marked, and may correct one and send it again. A hidden entry stays hidden.
  An entry sent at that very moment answers `409 decided_meanwhile`, a request `409 already_linked`; no request is left waiting on a linked account. *"Not them"* declines the claim and in the same transaction sends a request of the other
  kind with what they had typed (`details.notThem: {name, note}`), so nothing is lost and the member is asked how they
  are related; the administrator then adds them as a new person (settled at once), links them to somebody else ("Is this you?";
  a No gives them back what no administrator has approved), or declines for good: the entries stay the account's alone.
  *Given back*, an entry waits again, also one the page showed at once (the record's version then moves; a declined one stays declined); its lines in the change log
  stay without what they said, and a place that only it named, and that was made for it, is gone.
  *Removed*, the account takes the provisional person, its entries and every stored file with it.
  Tests: `test/waiting-setup.test.ts`, `test/waiting-review.test.ts`, `test/hidden.test.ts`; the pages: `web/src/setup-waiting.test.ts`.
- **A removed account leaves what is the record's.** A member's homes, events and pictures that an administrator approved stay on the
  page they are on. Those that wait stay in the contributions queue and are decided there like any other, from "A member"
  (`by: {sub, name: "A member", email: "", gone: true}`: nothing says any more who it was); a declined one stays listed as that, for
  administrators only. The dialog on the Accounts page says so.
- **What an administrator decided about an account, its member cannot undo** (`claimRule` in `core/setup.ts`). One whose person an
  administrator took away, or whose request one declined, does not link itself again, whoever it is put on in between. It has no search
  (`403 ask_administrator`; `identity.askOnly` and `identity.approvalFirst: true`) and tells the administrators who it is; a choice it was
  offered earlier becomes a pending request naming that person (`details.claim`, notice `identity-claim`), which is listed on the Identity page
  as "Waiting to be let in": Approve, or Not them. One that was invited or made as a particular person and answered "No, that is
  not me" may search and link itself, but is offered only people whose recorded birth year is the one typed, never someone on the name alone
  (that would say who is living).
- **Invitations the site emails** (`core/invitations.ts`), where `emailViaSes` is on. `POST /api/admin/invites/email`
  `{personId, email, expiresDays, message?, label?, livingConfirmed?}` → `{invite}`, without a code: nobody is shown the
  link. The checks on the person are those of any person invite; `409 address_has_account` for an address the Accounts page
  shows, `409 mail_off` where the site cannot email strangers, `429 too_many_to_address | too_many_invites`, `502 mail_failed`
  (nothing is left behind). `message` is at most 300 characters of the administrator's own, escaped, in the email only.
  `GET /api/admin/invites` says `canEmail`, and per invite `email`, `sentAt` and `waiting` (opened, the first sign-in not
  finished). `POST /api/admin/invites/{id}/send` `{message?}` sends it again: a new code, the one before ends, and it lasts as
  long again; also for one that ran out, or was opened and left. A new invitation of the same person at another address ends
  what was emailed before. Only an administrator's own session gets here: no tool leads to it, `list_invites` leaves
  the address out, and `create_invite` emails nobody but the administrator.
  - *The code* is 24 characters (about 119 bits), stored as its hash like any other, in the fragment of
    `/invite#<code>`; its length is how the page knows it. The address is in `fh.invite.email` (migration 020) and in the
    change log's entry (`detail.to`, shown to administrators as `invited: {personId, to}`), and goes from both when the
    account is removed for good.
  - *Taking it up.* `POST /api/auth/invitation` `{code}` → `{invitation: {person, invitedBy, sentTo (masked), expiresAt}}`.
    `POST /api/auth/join` `{code, password}` → the next step of a sign-in (`{next:"code", factor:"email"}`): the
    address is the invite's and nothing in the request can say another; `POST /api/auth/register` refuses such a code. Every link that
    cannot be used, for whatever reason, an account or a user at the address included, gets one `400 invite_invalid`, from both routes. An
    address with such an invitation waiting joins with that alone: `register` with any other invite gives its usual answer
    and does nothing (`register_address_invited`), and `join` has its own count, by invitation, so nobody without the link uses it up.
  - *The proofs of the mailbox*: the link arrived there, and the code of the first sign-in goes there. There is no registration code
    between them. The second proof is not left out, and could not be (Cognito requires it): it is what makes a forwarded or
    stolen link worth nothing. Until it has been given the account is `pending`, opens nothing, and the same link can be used
    again with another password; a sign-in that began with a password that no longer holds cannot finish. What decides is the account's own row
    (`core/invites.ts`): each choice of a password moves its `updated_at` on, before and after the password is set, and the
    statement that makes the account active asks for the time read before the password was checked. Should a choice and the finish
    meet all the same, the account keeps its owner and loses its password: they are emailed a link to choose another.
  - *The account* is linked, `confirmed` and settled from the start (`setup_state: details`; audited as `identity-confirmed` with
    `how: "emailed-invitation"`), so everything a confirmed member may do is open at once and no administrator is waited for.
    `GET /api/setup` says `identity: {mode:"settled", welcome:true, person}` while its member is at the first step: the page
    says whose page is theirs, and "This is not me" (`POST /api/setup/identity {confirm:false}`) unlinks, ends what the
    session and its tokens could reach, and tells the administrators.
  - *Whoever sent it is told* by email when somebody has joined with it: as whom, at which address, and how to disable the account if that is
    not who was meant. The Invites page asks for the address twice, the second time with the person's name beside it.
  - *Without migration 020* nothing else is affected: `canEmail` is false, and the columns are named only where there is an address.
  - *An address or person with an account in use* is never touched. A registration at the address that was never finished makes way;
    a user somebody made in the user pool does not.
  - Tests: `test/invitations.test.ts`.
- **A link sent by hand still asks "Is this you?" first.** The link of a person invite is confirmed from the start as well, and no
  administrator is waited for; but the site does not know who was sent it, so its member answers one question before anything
  of the family opens. An emailed invitation does not need to: an administrator said whose mailbox it is.
- **The invite link has its own preview card.** `/invite` serves the app shell (`invite.html`, made at synth from
  `web/index.html` by `infra/lib/site.ts` `renderInviteHtml`; the CloudFront viewer-request function maps
  `/invite` to it and redirects `/invite/` to `/invite`) with the title "You're invited · <site title>", a
  description naming the family from the deployment's configuration, and `dist/share-card-invite.png`
  (`scripts/share-card.ts`). The page reads the fragment as the code, opens registration with it filled in,
  and takes it out of the address and the history.
- **Cognito cannot be used to walk around this.** Self sign-up is **off** on the pool
  (`AllowAdminCreateUserOnly`), so the public `SignUp` API is refused whoever calls it; there are no Lambda
  triggers. A user is created only by the api Lambda (`AdminCreateUser`, for a registration whose invite it
  spends in the same request, in one database transaction) or by an administrator in the pool itself. The app
  client allows no browser-side sign-in flow (only `ALLOW_ADMIN_USER_PASSWORD_AUTH` and refresh), so every
  account, however it was made, signs in only through the site, with its second factor.
- **Registration makes the account of that person.** Spending the invite and creating the account row for the
  invite's person (`link_state` confirmed, `invited_by` the admin) are one transaction; the registration's
  emailed code then proves the mailbox, and the password is chosen when the code is entered.
- **Accounts can also be made, and made administrators, directly in Cognito.** An administrator may create a
  user in the pool (the console, or `scripts/create-account.ts`); Cognito emails a temporary password, and the
  first sign-in is "choose a new password", then the second step (a code by email, or enrolment). The account row is made at that first
  sign-in: linked to `custom:person_id` when the administrator set it, otherwise **unlinked** (no family data
  until an administrator links it or the member finds themselves; "Accounts" below).
  **The pool's `admins` group is the source of truth for admin rights**: adding a user to it in the console, with
  `scripts/make-admin.ts` or on the Users page makes them an administrator; the last one cannot be unmade from
  the app (`409 last_admin`). Nothing here lets a non-admin create an account.
- **Members do not choose who they are.** The account page shows the linked person and says to ask an
  administrator if it is wrong; `PATCH /api/me` with `personId` answers `410 link_by_admin`. An administrator
  changes a link on the Users page (`{set}`), including their own. At first sign-in every member is asked "Is
  this you?" once ("Routes: first-sign-in setup"), except one who came with an invitation the site emailed.
- **The first administrator** is made in the user pool, not in any configuration: docs/deploy.md, "Become the
  first admin" (`scripts/create-account.ts`, or the console, then `scripts/db-bootstrap-admin.ts`). There is no
  `adminEmails` and no `ADMIN_EMAILS`.

### Two-factor sign-in

- **Required for everyone** (`MfaConfiguration: ON`). Factors: an authenticator app (TOTP), and, when the pool
  sends through SES (`emailViaSes`, `EMAIL_CODES=1`), a code sent by email. A member has one of: emailed codes
  only; authenticator only; authenticator with emailed codes as a backup (their choice, a checkbox).
- **Emailed codes are the default where they can be sent.** Nobody chooses or installs anything: an account without a second
  factor gets them, and the answer to its password is "we have emailed you a code". That holds for a registration (`confirm` goes straight on to the code), an account an operator made with a temporary
  password, an emailed invitation, and after an administrator's help. An account that has a factor keeps it. Where the pool cannot
  send them everything is as before: an authenticator app, set up at the first sign-in. The adapter sets the preference in
  so many words before the sign-in that needs it, because what Cognito does for a user with an address and no
  preference depends on the pool's recovery settings; and only for a user who certainly has no factor (just made, or answered
  with `MFA_SETUP`), since `UserMFASettingList` is not known to name every authenticator. **Closed when in doubt:** if Cognito
  does not take the preference, nobody goes on: the sign-in, the joining or the help ends in `502 no_code`, and there is no way to
  a session, nor to setting something up, with the password alone.
- **Codes are counted by address**: 10 an hour, 30 a day, only for right passwords. Beyond that the password is not looked at and no code
  sent: `429 too_many_codes`, "use the latest one", and the sign-in that waits goes on.
- **How somebody signs in from now on** (`routes/own-sign-in.ts`, `web/src/own-sign-in.ts`). First the mailbox is proved, by the first
  emailed code, whatever way the account was made; then one page, `/second-step`, asks: an authenticator app, or codes by email.
  Two equal answers; beside the second, in an ordinary line, that a forgotten password then needs an administrator. Until it is
  answered the account's `mfa` is `choosing` and `GET /api/me` says `mfa:"email", choose:true`: codes by email *are* the second factor
  meanwhile, at Cognito too, so whoever closes the page comes back to it after password and code, never after a password alone.
  "Email" is then only written down; the app is `app/setup` and `app/verify`, and nothing has changed until its first code. The
  same page changes it later, from the account page. Where codes cannot be emailed there is no choice: enrolment, as below.
- **An open session is not enough** for any of that. `app/setup`, and `second-step` for whoever has an app, want the password they have
  now (`current`; `403 password_needed`, on which the page asks for it in its own place; `400 wrong_password`), unless the
  sign-in itself (`auth_time`, which a renewal keeps) is under 15 minutes old. `app/verify` goes on only from a setup begun in the same
  browser. `password` and `address` always want it. Without this a browser left open could put another app on the account, and
  with that open "Forgot your password?". Each acts on the account of the verified session, and refuses a refresh token of another.
- **Changing the address** (`core/address-change.ts`), where codes are emailed. The new address and the password; a code to the
  new address, a notice to the old one; the code typed in; only then does it change, and other sessions end (`core/session.ts`
  `keepOnly`), this one goes on and assistants stay connected. An address somebody has, or is invited at, gets the usual answer in
  the usual time and no email. The old address then has a link, `/address-back#<account>.<secret>`, for a week: pressed on its page
  it puts the old address back, makes codes to it the one second factor, signs everybody out and ends assistants and tokens. It
  leaves the password alone: a mailbox somebody has given up must not open the account. The email with the code says nothing of whose
  account it is; the notices to the old address show the new one as `g•••@e•••.org`. There is no change of a member's address by an
  administrator. Tests: `test/address.test.ts`.
- **The flow** (BFF; the browser never talks to Cognito). `AdminInitiateAuth` answers a correct password with a
  challenge, which `aws/cognito.ts` maps to a step: `SOFTWARE_TOKEN_MFA` → enter the authenticator code;
  `EMAIL_OTP` → enter the emailed code; `SELECT_MFA_TYPE` (both factors, none preferred; the email one counts only for a
  member who has it on) → the authenticator code
  is asked for and "Use an emailed code instead" answers the challenge with the email factor, which sends the
  code; `MFA_SETUP` → enrolment. If Cognito ever answers the password with tokens (it may hand a member without
  a factor one-time tokens), they are not a session: the refresh token is revoked at once and the access token is
  used only to enrol, after which the member signs in again.
- **Enrolment.** Authenticator: `AssociateSoftwareToken` (with the sign-in session) returns the key; the page
  draws it as a QR code itself (`web/src/qr.ts`, written for this: no library, nothing fetched, the key in no URL
  and no log) and shows it as text; the first code goes to `VerifySoftwareToken`, and answering `MFA_SETUP` with
  the session it returns completes the sign-in. The key is kept in the pending sign-in item (15 minutes) so a
  reloaded page shows the same one.
- **Lost phone, and forgotten passwords.** Cognito never sends a password-reset code to a mailbox
  that is also the member's second factor, and the API refuses the same itself (`forgot` sends nothing to an
  account with the email factor): the mailbox alone must not open an account. Members with the authenticator only reset
  their password by email. Everyone else is helped by an administrator: **"Help them sign in again"** (Accounts page, one
  press; `mfa-reset`) removes the member's factors (`AdminSetUserMFAPreference`, `AdminDeleteSoftwareToken`), signs them out
  everywhere and is recorded with who and when. Where codes are emailed they are the second factor from then on, and one
  email says what to do, with a link `/new-password#<account>.<secret>` (`core/sign-in-help.ts`): it lets them choose a new
  password once, for three days, after which the sign-in goes on to its code (`400 link_invalid` for any other link). Only its
  hash is kept, a newer one ends it, and so does signing in. Where codes are not emailed the next sign-in is enrolment, as
  before. The forgot-password page tells everyone the same, whatever they typed: if no email comes, ask the person who
  invited you. Whoever is signed in and knows their password changes it on the account page. Tests: `test/second-step.test.ts`.
- **Limits.** 5 wrong codes end a sign-in; 30 code attempts per account per day; an authenticator code works once.
- **MCP and OAuth** inherit all of it: `/oauth/authorize` rides the site session, which does not exist before the
  second factor (test: `test/oauth.test.ts` "inherits two-factor sign-in"). Bearer tokens are unaffected.
- **Locally, in tests and on a self-hosted site** the site's own provider (`identity/provider.ts`; in memory: `memory/auth.ts`) asks for the same steps and checks real TOTP
  codes (`core/totp.ts`). The dev server emails codes by default, as a family's site does: it prints them
  (`[local] sign-in code for …`), and the link of an invitation or of a new password. `FH_DEV_EMAIL_CODES=0` is a site that
  cannot send them (an authenticator app for everyone, invites as links only). `FH_DEV_INVITE_FOR=<person id>` chooses
  who the seeded invite is for. A file named by its web address is not fetched there:
  `https://files.example.org/<file>` answers with that file of the workspace's pictures, and `FH_DEV_WEB=1`
  fetches from the real internet.
- **CDK.** Everything is the L2 construct (`mfa`, `mfaSecondFactor {otp, email}`, `UserPoolEmail.withSES`,
  `accountRecovery`, `authSessionValidity`, `ses.EmailIdentity`); CloudFormation applies `EnabledMfas` with
  `SetUserPoolMfaConfig` semantics, so there is no custom resource. One L1 property is set directly: the wording of
  the sign-in code email (`EmailAuthenticationSubject`/`Message`). cdk-nag's MFA finding (COG2) passes unsuppressed.
- **Security notices.** After something important about an account has changed, the API itself emails the
  account's own address a short notice (`core/notices.ts`, through the `Mailer` port: SES v2 `SendEmail` from
  `emailFrom` in AWS, kept in memory in tests, one printed line on the dev server). Sent once, after the change
  succeeded, never for an ordinary sign-in: a password reset completed (`POST /api/auth/reset`, or with the link of an
  administrator's help) or changed on the account page; every authenticator app set up, with or without emailed codes as a backup
  (emailed codes by default are nobody's change, and nothing is sent); an admin's "Help them sign in again" (it
  says what to do next); admin rights given or removed; the account disabled,
  enabled again (`/api/admin/users/{sub}/disable`, or `hide`/`unhide` with `kind: account`) or removed; a personal
  token made; an assistant given the administrator right, or an invite made by one; an administrator's "Sign out
  everywhere". Each
  says what changed and when (UTC), "if this was you, there is nothing to do", and what to do if not (reset the
  password from the sign-in page, tell a family administrator), with one button to `/login`; never a password,
  code, IP address or anyone else's name. The look matches the Cognito emails (`infra/lib/email-templates.ts`),
  with a plain-text part. Sending never fails the request or holds it longer than 3 s; a failure is one log
  line (`notice_failed`, with the notice's kind and no address). The template for emailed codes turned off exists, but no route sends it yet.
- **Passkeys** are not built. They can coexist with required MFA: a passkey with user verification satisfies it
  as the first factor when the pool's `WebAuthnConfiguration.FactorConfiguration` is
  `MULTI_FACTOR_WITH_USER_VERIFICATION` (a passkey is never a second factor after a password).

## The database of record, accounts and first sign-in (supersedes earlier wording anywhere in this spec)

Built in December 2026, replacing the JSON snapshot in S3 with read-time overlays, the DynamoDB items for
invites, profiles, consent, suggestions, uploads, task state and the audit trail, the Cognito sign-up
triggers and `adminEmails`. The earlier sections of this spec have been brought in line with it; this
section is the detail. `docs/database.md` describes every table and query.

### What is where

- **Aurora DSQL** (schema `fh`) is the record: people, parent links, partnerships, events, places,
  sources and their files, citations, pictures, chapters, the notebooks (as documents), accounts,
  invites, suggestions, attachments, identity requests, contributions and the change log.
- **S3**: pictures (`media/*`), uploads (`uploads/*`) and the nightly export (`exports/<date>/*.ndjson`,
  35 days) in the data bucket; saved copies and scans of sources (`sources/*`, `cache/*`, `web/*`) in the archive
  bucket. `data/*.json` is no longer read by anything.
- **DynamoDB**: only what expires by itself (`TOKEN#`, `OAUTH…#`, `SIGNIN#`, `PENDINGREG#`, `IDFIND#`, `IDREQUEST#`, `RATE#`).
- **Reading**: the api function loads the tree into memory on cold start and keeps it until the one-row
  `fh.tree_version` moves (checked at most every 10 s; every write to the tree bumps it in its own
  transaction). The long texts and timeline of one profile are read on demand. An approved suggestion is
  real row changes in one transaction with change-log entries; there are no overlays (people and sources
  an approved suggestion changed still carry `overlay: true`).
- **Functions**: `api` (`src/handler.ts`; env `TABLE_NAME`, `DATA_BUCKET`, `ARCHIVE_BUCKET`, `DSQL_ENDPOINT`,
  `DSQL_DB_ROLE=fh_api`, `USER_POOL_ID`, `USER_POOL_CLIENT_ID`, `SITE_ORIGIN`, `SITE_TITLE`, `SITE_SHORT_NAME` (only when the configuration gives one), `EMAIL_CODES`,
  `MEMBER_CHANGES`, `IMAGE_FUNCTION`, `COPY_FUNCTION`), `export` (`src/exportHandler.ts`; `DSQL_ENDPOINT`,
  `DSQL_DB_ROLE=fh_export`, `EXPORT_BUCKET`, `EXPORT_PREFIX`; nightly by EventBridge), `image`
  (`src/imageHandler.ts`; `DATA_BUCKET`; invoked by `api` only), `copy` (`src/copyHandler.ts`; `DSQL_ENDPOINT`,
  `DSQL_DB_ROLE=fh_copier`, `ARCHIVE_BUCKET`; invoked by `api` and four times a day). IAM: `dsql:DbConnect` on the cluster for
  `api`, `export` and `copy` (never `DbConnectAdmin`); the S3 prefixes each needs; `lambda:InvokeFunction` on the
  image and copy functions for `api`. Stack outputs add `DbEndpoint`, `DbClusterId`, `DbClusterArn`, `ApiRoleArn`,
  `ExportRoleArn`, `CopierRoleArn`, `ExportFunctionName`, `ImageFunctionName`, `CopyFunctionName`.
- **Scripts**: `scripts/db-migrate.ts` (schema, database roles, IAM mapping, then the shared-timeline seed),
  `scripts/db-seed.ts` (the seed alone), `scripts/import-workspace.ts`,
  `scripts/db-export.ts`, `scripts/db-bootstrap-admin.ts`, `scripts/create-account.ts`,
  `scripts/db-verify-import.ts` (imports a workspace into a throw-away database and compares every profile
  with the JSON). `--local <dir>` runs the first four against a PGlite database on disk.

### Accounts

- **Self sign-up is off** (`AllowAdminCreateUserOnly`). An account comes to exist in one of two ways, both
  starting with an administrator: an **invite** (made by an admin for one named person, single use,
  `expiresDays` required, 1 to 30), or **a user created directly in the user pool** (the Cognito console,
  or `scripts/create-account.ts`), optionally with `custom:person_id` (an attribute the app client can
  neither read nor write).
- **Admin rights are the pool's `admins` group**, read from the verified ID token on every request.
  `account.role` is a copy for display. Changing the group in the console takes effect at the account's
  next token refresh (at most an hour); `POST /api/admin/users/{sub}/admin` changes the group itself and
  stamps `valid_after` so it takes effect at once. The last admin cannot be unmade (`409 last_admin`).
- **An account belongs to one person** (`account.person_id`, unique). It may be empty only while the
  account is `unlinked`. `linkStatus` in API answers: `confirmed` (an administrator's link: invite,
  `custom:person_id`, the Users page), `pending` (the member found themselves: `self-confirmed`, not yet
  confirmed by an admin; it opens no branch for research), `none` (unlinked).
- **No family data before identity is settled.** `user.settled` is true once the account has a person and
  its member has answered "Is this you?" with yes. Until then every route except `GET /api/me`,
  `POST /api/me/sign-out-everywhere`, `/api/setup/*` and, while a request of theirs waits, the few of "While somebody waits" answers `403 identity_required` (or `403 unlinked` when there is no person), bearer tokens
  are not accepted, and the OAuth pages treat the account as signed out. An admin in that state also has
  `/api/admin/*`.

### Routes: registration and sign-in (all public, `X-FH: 1` on writes)

- `POST /api/auth/register` `{email, givenName, familyName, birthSurname?, inviteCode, password?}` →
  `{next: "confirm"}` and the `fh_reg` cookie. The API creates the user (Cognito emails a registration
  code), and in one transaction spends the invite and creates the account for the invite's person.
  `password`, when sent, is only checked against the policy (`400 weak_password`); it is not kept.
  `400 invite_invalid` for a missing, wrong, expired, revoked or used invite, and for a person who already
  has an account. Registering an address that a registration is waiting on (its code not entered yet):

  | the caller | what waits was made | outcome |
  |---|---|---|
  | the same browser (its `fh_reg` cookie) | anyhow | replaced |
  | any browser | over 24 h ago: its code has run out | replaced |
  | another browser, a person invite | with a group link | replaced |
  | any browser, the very person invite what waits was made with | with that invite | the same registration, a new code |
  | another browser, another person invite | with a person invite | stays |
  | another browser, a group link (that one or another) | anyhow | stays |

  Replaced: it is withdrawn, its invite or place is free again and a new code is sent. Stays, as does a user an
  administrator made in the user pool who has not signed in yet: nothing changes, the answer is the usual one, no
  invite is spent and no code is sent (`register_address_waiting` in the log). A full group link answers
  `400 invite_invalid` to all but the browser that began. **Codes:** an address is sent at most 6 a day, by registering
  and by `resend` together, at most 4 of them for registrations with a group link, so that links cannot use up what
  an invited person needs; it is counted before anything is withdrawn, and beyond it the newest code still works
  (`register_code_limit`). One group link puts one address in waiting at most 3 times a week
  (`register_hold_limit`). So a relative with a group link who changes browser half way goes back to the first one,
  waits a day, or asks for an invite of their own; the page and the messages say so.
- `POST /api/auth/confirm` `{email, code, password}` → `{ok: true}`. **`password` is required here**: the
  emailed code proves the mailbox and the password becomes the account's password. Only in the browser
  that registered (`fh_reg`). `400 invalid_code`, `400 weak_password`.
- `POST /api/auth/resend` `{email}` → `{ok: true}` always; sends a new code to a registration in waiting, for the
  browser that made it only (`fh_reg`), within the address's codes for the day: each new code ends the one before.
- `POST /api/auth/login` `{email, password}` → the next step, never a session:
  `{next: "password"}` (**new**: the password was a temporary one; choose a new one),
  `{next: "setup", factors}` or `{next: "code", factor, sentTo?, canEmail}`. An unconfirmed registration
  answers `401 invalid_credentials` like any wrong password (`403 not_confirmed` no longer occurs).
- `POST /api/auth/new-password` `{password}` (**new**) → the next step (`setup` or `code`), no session.
  `400 weak_password` (may be tried again), `409 not_expected`, `401 signin_expired`. While a sign-in is at
  the `password` step the `/api/auth/mfa/*` routes answer `409 password_required`.
- `POST /api/auth/confirm` where codes are emailed also begins the sign-in: `{ok:true, next:"code", factor:"email", …}`.
- Unchanged: `GET /api/auth/mfa`, `POST /api/auth/mfa/code`, `/mfa/email`, `/mfa/setup/totp`,
  `/mfa/setup/verify`, `/refresh`, `/logout`, `/forgot`, `/reset`, `GET /api/auth/next`.
- `GET /api/me` → `{user}` with, besides the earlier fields, `settled: boolean`, `setup:
  "confirm-identity"|"details"|"research"|"picture"|"life"|"done"` (`research` while the research question is
  owed, below) and, only for an unlinked account, `unlinked: true`.
  `PATCH /api/me` takes `givenName`, `familyName`, `birthSurname`, `researchConsent` (`personId` → `410 link_by_admin`).

### Routes: first-sign-in setup (signed in; open before identity is settled)

- `GET /api/setup` → `{state, steps: [{id, status: "todo"|"current"|"done"|"skipped"}], settled, identity,
  selfContributions, root?: true}` (`root`: the tree is built around them, "Research scope and consent"). `identity` is one of `{mode: "confirm", person: {name, birthYear, parents: [names]}}`
  (the account is tied to a person: ask), `{mode: "find", lastRequest?, added?, mayJoin?: true, approvalFirst?, askOnly?, addSelf?: "first"|"missing"}` (unlinked: ask who they are; `mayJoin`, also with `waiting`: they may add themselves through a relative; `approvalFirst` and `askOnly`, together: an administrator has said no to them; `addSelf`, for an
  administrator: they may add themselves; `first` while the record has nobody in it, when there is nothing to search),
  `{mode: "waiting", request: {id, status, kind, note, created, decidedAt, details}, added: {homes, events, pictures}}` (a request is with the admins, and
  `state` and `steps` go on through the later steps with `settled: false`; `added`: how much is kept for them, also with `find` after a request was declined;
  `details` is what the member sent, as they typed it, so any browser of theirs can show it), `{mode: "settled"}`.
- `POST /api/setup/identity` `{confirm: true|false}` → the status. Yes settles identity (`state: "details"`, or the step they had come to while they waited).
  No removes the link (the account is unlinked) and leaves an admin notice.
- `POST /api/setup/identity/search` `{name, birthSurname?, born, parentName?}` →
  `{candidates: [{ref, name, birthYear, parents: [names]}], attemptsLeft}`: at most 3, never anyone who has died
  or is a child. First those whose name is the same or close **and** whose birth year is the same; then living
  people with **no birth year on record** and no account whose name matches strictly (a typed surname, or the
  birth surname, is the surname of one of their names or "also known as" names, and the typed first name is
  the first given name of one of them or a one-word known name: "Gil Quill" finds "Gil Oren Quill", "Oren
  Quill" does not; no typos, case, accents and Jr/Sr aside). A parent's name, when given, ranks within each
  group (`birthYear: null` shows as "year of birth not on record"). `name` needs a first name and a surname and
  `born` a year (`400 invalid_input`); 6 searches a day per account (`429 too_many_attempts`); each is logged
  as counts. `ref` is an opaque handle (15 minutes, this account, single use), never a person id. An account that
  said "No, that is not me" gets the first group only; one an administrator unlinked or declined gets
  `403 ask_administrator`.
- `POST /api/setup/identity/claim` `{ref}` → the status, settled, `linkStatus: "pending"`. For an account that an administrator has said no to: the status, not settled, `identity.mode: "waiting"` with
  `request.kind: "claim"` (nothing is linked until an administrator approves; `409 already_requested` while one waits).
  `400 invalid_choice` (unknown or used handle), `409 person_taken` ("That person is already linked to an
  account. Ask an administrator."), `409 already_linked`.
- `POST /api/setup/relative/search` `{relation: "parent"|"spouse"|"grandparent"|"uncle-aunt", name, born?, parentName?}` →
  `{candidates: [{ref, name, birthYear, deathYear, died, parents: [names]}], more, attemptsLeft}`: at most 3 (`more`: there are others). `400 invalid_input`
  without a first name and a surname, `429 too_many_attempts` after 6 a day, `409 already_linked`, `403 ask_administrator` for an account an
  administrator has said no to or that has added itself before; those two from the next two routes as well. Logged as the relation and counts. `ref` is an opaque
  handle: 15 minutes, this account, once, and for the next route only.
- `POST /api/setup/relative/choose` `{ref}` → `{choice, relation, relative, parents: [{ref, name, birthYear, deathYear, of}], sides: [{ref, name}]}`: `parents`, who may be the
  parent in between, and `of`, through whom; `sides`, with an uncle or aunt, they and whoever they married. Kept for an hour. `400 invalid_choice`.
- `POST /api/setup/relative/join` `{choice, name, born?, birthSurname?, sex?: "F"|"M", parent?: {ref} | {name, sex?, living?: true, side?}, allowDuplicate?: true}` → the status, settled,
  `linkStatus: "pending"`. `400 parent_needed` (with a grandparent, an uncle or an aunt), `400 impossible_years` (the parent's or grandparent's years rule
  theirs out, in words), `400 invalid_choice`, `409 namesake_exists {candidates: [{ref, name, birthYear, parents}]}` (`ref` for `claim`), `409 conflict` (nothing was
  done), `429` after 10 tries a day.
  (All three are under `/api/setup/`, which is what the router opens to an account that is not settled.)
- An account has one request or claim with the administrators at a time (`409 already_requested`, also of many sent
  at once: a short-lived `IDREQUEST#<sub>`/`META` lets one through) and sends at most 5 a day (`429 too_many_attempts`).
- `POST /api/setup/identity/request` `{name, birthSurname?, born?, parents?, spouse?, relation}` (free text;
  `name` and `relation` required) → the status with `identity.mode: "waiting"`. `409 already_requested`, except from somebody
  whose claim was turned down: it then fills in the request that waits because of it (20 times a day).
- `POST /api/setup/identity/add` `{name, birthSurname?, born?, sex?: "F"|"M", allowDuplicate?}` (administrators only) → the
  status, settled: an administrator with no person adds themselves. One step makes the person (living, `confirmed`,
  on their own word), links the account (`confirmed`), settles it, fills the account's names where the user pool gave
  none, and makes them the root of a record that has none. `409 namesake_exists {candidates}` while someone of that name is
  on record, unless `allowDuplicate`; `409 already_linked`; `400 invalid_input`. It is the first page of a new site
  ("Start your family tree"), and what the setup offers an administrator whom nobody in the record matches, in
  place of a request to the administrators.
- `POST /api/setup/step` `{step: "details"|"picture"|"life", action: "done"|"skip"}` → the status. Needs a
  settled identity, or a request that waits (`409 identity_required`).
- **The research question** (step `research`, between `details` and `picture`: the one step that affects other
  people's work, so it comes early). "May relatives research your branch of the family?" with "If you say yes,
  other relatives who have signed in, and the AI assistants they connect, may look for more about you, your
  ancestors and your descendants, and send in what they find. Nothing they send is added to the family record
  until an administrator has checked it. You can change your mind at any time on your account page." and two
  equal buttons, neither chosen beforehand: **Yes, that is fine** / **Not now**. It is not a stored
  `setup_state` (whose CHECK has no room for it) but derived from the consent (`researchOwed` in
  `core/profile.ts`): it is `current`, and `state` is `"research"`, while the identity is settled, the stored
  state is past details (`picture`, `life` or `done`), `research_consent` is off and `research_consent_at` is
  null; it is `done` once consent is on or the question was answered (either way). `research_consent_at` is
  therefore the time of the member's last decision about consent: switching it on the account page, or "Not
  now" here. It is never cleared, so the question is asked once. A member who finished or skipped the setup
  before the question existed has never decided, so they are asked it once, alone (`user.setup: "research"`;
  the app shows it after sign-in or on the front page, never in place of a page they asked for, with no list
  of steps and nothing else of the setup), and either answer opens the front page again. It never closes
  anything: the record stays open whatever the answer, and the request is refused only before identity is
  settled. An account waiting for an administrator is asked like any other; a yes
  opens nothing before the account is linked by an administrator and its identity is settled (`openBranchOf`).
  `POST /api/setup/research` `{consent: true|false}` → the status. `true` switches research consent on through
  the very path of `PATCH /api/me {researchConsent: true}` (`saveAccount` in `routes/me.ts`: the same write,
  timestamp, `research_consent` log line and refresh of the open branches; `400 link_required` when the
  account's person is not in the record). `false` leaves consent off and sets `research_consent_at` if it was
  null (consent that is on is never switched off here: that is the account page's job). `409
  identity_required` before identity is settled, unless a request waits; `400 invalid_input` for anything but a boolean.

### Routes: a member's own story (signed in, identity settled or a request about it waiting; always about the member's own person)

- `GET /api/me/story` → `{personId, events: [StoryEvent], pictures: [StoryPicture], contribution: {id, status,
  note}|null, mode}`. `contribution`: what an administrator has said, or is asked, of something that is still in the story: the newest
  contribution about that person that the member did not decide themselves and that has an entry left, an approved one only while nothing has
  been shown at once since. Else null: what shows at once is nobody's approval. `StoryEvent`: `{id, kind, date, year, endYear, place, text, review: "pending"|"approved"}`.
  Entries are those about the person the account is linked to now, and pictures those sent from here (one added
  on a page or with a story is not). `waiting: true` on an entry: a change asked for waits, as below.
  `StoryPicture`: `{id, url, avatarUrl, width, height, caption, takenDate, takenYear, place, people: [ids],
  profile, crop: {x, y, size}|null, review}`.
- `POST /api/me/story/events` `{kind, date?, fromYear?, toYear?, place?, text?}` → `{event}`. `kind`: residence,
  birth, baptism, work, military, migration, marriage, other. A residence needs `place`; anything else a
  sentence or a place. `place` is a town: `400 street_address` for anything that reads like a street address.
  `PATCH /api/me/story/events/{id}` (the same fields) → `{event, waiting}`; `DELETE …/{id}` → `{ok: true,
  waiting}`. `202` with `waiting: true` when it waits (see "Changing an entry" below).
- `POST /api/me/story/pictures` `{uploadId, takenDate?, place?, caption?, people?: [person ids], profile?,
  crop?: {x, y, size}}` → `{picture}`. `uploadId` comes from `POST /api/uploads` (JPEG or PNG). The image
  function re-encodes it first (upright, all metadata dropped, at most 2400 px a side, JPEG, plus a 400 px
  square portrait) and deletes the upload. `400 not_an_image` (it did not decode; HEIC is not readable:
  "choose JPEG or PNG"), `400 invalid_upload`, `413 too_large`, `400 invalid_person`.
  `PATCH /api/me/story/pictures/{id}` `{caption?, takenDate?, place?, people?, profile?, crop?}` → `{picture,
  waiting}` (a new `crop` cuts the portrait again); `DELETE …/{id}` → `{ok: true, waiting}`. A picture that waits
  with a change of a page or a story is changed by withdrawing that (`409 waiting`); one that was added there and
  approved, on that page (`409 change_on_page`).
- Changing an entry. One the family does not see yet (waiting or declined) is **sent again**: the changed one takes
  its place under a **new id**, so that an administrator who has the earlier one on screen cannot approve words
  they have not read; deleting it deletes it for good, a picture's files too. By hand under `at-once` what is sent again shows at once, with two
  exceptions. A **declined** one has to say something different (an event's fields; a picture's caption, date, place or people): sent as it
  was, or only chosen as the portrait or cut again, it answers `409 declined`. A picture that names somebody else with an account (for a
  member nobody has confirmed, anybody else) goes on waiting. One the family sees is part of the
  page, and is changed and removed by the page's own editor and its rules ("Edit profile"): what rests on the
  member's own word at once; what rests on a document, and every removal of a picture, once an administrator
  agrees. Who is in a picture goes by the tag rules (each person added or taken off is a tag request). The square
  and the choice of the profile picture are the member's own, at once; a new profile picture that waits leaves the
  one the family sees until it is approved. An account whose link no administrator has confirmed waits for all of
  it under `approve-first` (its square cannot wait: `403 link_unconfirmed`). By hand, where `memberChanges` is `at-once`, all of
  this applies at once, a removal of a picture included, for everyone linked to a person. Every change that is
  made is in the change log.
- `GET /api/story/pictures/{id}/file[?avatar=1]` → `302` to a five-minute link: for the contributor and
  admins always, for everyone once approved (`403` otherwise). Approved pictures are also ordinary media
  (`/api/media`, `person.media`, `person.photo`).
- Visibility: an entry of somebody linked to a person, confirmed or not, is `review: "approved"` at once, a picture too, and is in the
  change log; it makes no queue item. Whoever else is named in the picture and has an account is asked about their name in it. An entry
  waits (`pending`, seen by its author and admins only) while the account is linked to nobody, when it was sent by an assistant without the right to
  make changes, and for everything under `memberChanges: "approve-first"`. What was added while the account was linked to nobody goes by
  "While somebody waits" once it is linked.
- `GET /api/people/{id}/life` → `{person: {id, name, years}, entries: [LifeEntry], undated: [LifeEntry],
  places: [LifePlace]}`. `LifeEntry`: `{kind, year, endYear?, date, text, placeText, place: LifePlace|null,
  sources: [n], media?, origin: "record"|"research"|"self", pending?: true}` (`kind` is an event kind or
  `picture`; `pending` only on the viewer's own or, for admins, anyone's unapproved entries). `LifePlace`:
  `{id, name, country, region, latitude, longitude}` (coordinates null unless recorded). `entries` are in
  year order; undated things are in `undated`, never at a guessed year.
- `GET /api/people/{id}/links` → `{parents: [Link], children: [Link], partners: [Partner]}`. `Link`: `{id, name,
  kind, grade, possible, evidence, sources: [n], basis}`; `Partner`: `{id, name, partnershipId, kind, grade, startDate,
  startPlace, endDate, endReason, evidence, sources: [n], basis}`. `basis` says where the sources come from:
  `link` (cited on the link itself), `both` (nothing is cited on the link: these are the sources both
  people's own entries cite, which is how the research records a document naming two people), `child`
  (a parent link with no shared source: the sources of the child's entry, where the record argues who
  the parents were) or `none` (an empty `sources`: "no source yet"). The research cites sources per
  person, so most links are `both`; `GET /api/admin/links/unsourced` still counts only `link`.
- `GET /api/sources/{n}/files` → `{source, files: [{id, role, page, name, type, bytes}]}` in page order;
  `GET /api/sources/{n}/files/{fileId}` → `302` to a five-minute download (always an attachment).

### Routes: administrators (all `adminOnly`)

- Invites: `GET /api/admin/invites`; `POST /api/admin/invites/email` and `…/{id}/send` ("Invitations the site emails");
  `POST /api/admin/invites` `{personId, label?, expiresDays}` (**required**,
  1–30; `400 invalid_input`, `400 invalid_person`, `409 has_account`, and `409 not_marked_living` for someone the record
  has no death for but does not mark as living, until the page has asked and sends `livingConfirmed: true`; linking an
  account asks the same, and an assistant can do neither); `POST /api/admin/invites/{id}/link` → `{invite}` with its
  `code`, for an invite made through an assistant (`viaAssistant` in the list; read from the audit trail), whose
  code nobody has been told: a new code each time, and the one before stops working (`409 link_shown` for an invite
  made on the site, `409 invite_used`; audited as `invite-link-made`); `DELETE /api/admin/invites/{id}`.
- Accounts: `GET /api/admin/users` → one row per account: the earlier fields plus `personName`, `unlinked`,
  `lastSeenAt`, `invitedBy`, `settled` (the member has answered "Is this you?" with yes), `setup` (the step
  their first sign-in is at), `mfa` (`totp`, `email`, `totp+email` or null: as recorded when it was set up
  through the site or, for a factor set up in the user pool, the first time it was used), `mfaSetAt`,
  `mfaResetAt`, and `status` now also `PENDING` or `UNLINKED`. `GET /api/admin/users/unlinked` →
  `[{sub, email, name, isAdmin, created, lastSeenAt, suggestedPersonId}]`.
  `POST /api/admin/users/{sub}/link` `{set: personId}` (link or re-link; `409 person_taken`, `400 invalid_person`;
  the member is asked "Is this you?" again and their consent is switched off) | `{unlink: true}` (or
  `{confirm: false}`; `409 no_link`) | `{confirm: true}` (confirms a self-confirmed link) |
  `{add: {person: {name, …}, parents?: [ids], allowDuplicate?: true}, personId}` (a member who linked themselves to `personId` is somebody the record
  does not have: made and linked, settled; `409 namesake_exists {candidates}` as for a request). `personId` (with `set`: `from`) is who the page showed, and
  `unconfirmed: true` that the link was the member's own: `409 link_changed` when it is not so any more. →
  `{ok, personId, linkStatus, left?: {personId, onPage, changes, gone?: {parent?: {name, stays}}}}` (`left`: what stays on the page of the person a member had chosen and is not; `gone`: they had added that person themselves, who is out of the record, and `stays` whether the parent they named is still in it). `POST /api/admin/users/{sub}/link/confirm` does the last on its own.
  `POST …/admin` `{isAdmin}` (`409 last_admin`), `…/disable` `{disabled}`, `…/mfa-reset`, `…/remove` `{reason}`.
- Identity: `GET /api/admin/identity` → `{selfConfirmed: [{sub, email, name, personId, personName, since, birthYear, parents, added: {homes, events, pictures, onPage, waiting}, details, candidates, join?, namesakes?}],
  requests: [{id, sub, email, details, created, candidates}], total, more}`: the oldest 50 requests, `total` how many
  wait, `more` what to send as `?after=` for the next 50 (null at the end). `join`, of somebody who added themselves: `{relation, sex, placed, relative: {personId, name}, parent: {personId, name, made} | null, siblingOf}`
  (a `personId` is null when they are not in the record, or not any more), and `namesakes` others of that very name. `candidates` are the entries already in the
  record the request may be about, at most 10, closest first: `[{personId, name, born, died, living, minor,
  parents: [names], hasAccount, match}]` (`born`/`died` years or null). There is no privacy cap here: living or
  not, children too. `match` is `name-and-year` (the name fits, same or close, and the birth year is the one
  they gave), then `name` (the name matches strictly, as in the member's search, and no year contradicts it),
  then `name-other-year`; a parent named in the request ranks within each. The admin page shows them first,
  each with "Link to this person" (the `existingPersonId` approval below), and only then "None of these: add as
  a new person", which asks "There is already a <name> in the record. Add a second person anyway?". That button (with no
  likely entry, "Add as a new person") is one tap: the name and birth date they wrote, shown beside it, living, `confirmed`, tied to no
  parents. "Change details first" opens the same as a form, with a birthplace, the side, the line and the parents.
  `POST /api/admin/identity/requests/{id}/decision`
  `{decision: "approve", person: {name, …fields a patch may set}, parents?: [ids], allowDuplicate?: true}` |
  `{decision: "approve", existingPersonId}` | `{decision: "decline", note?}` → `{id, status, sub, personId?}`.
  `existingPersonId` must be someone living who is not a child (`400 invalid_person`), as for an invite.
  Making a person while someone with the same normalised full name (name or "also known as"; case, accents,
  punctuation and spacing aside) is in the record answers `409 namesake_exists` `{error, message, candidates}`
  (the namesakes first, those of that very name before those who also go by it, who have `also`: the name that
  matched; then the likely entries) and makes nothing, unless `allowDuplicate` is `true`. The names recorded on a
  person's page (a married name, a spelling) and the name they were born with count like the record's own "also known as". Approving links the account, with
  everything its member added while they waited ("While somebody waits": shown at once, or in the contributions queue under `approve-first`). A person made for them, of what they wrote, settles it (`settled: true`; not when the request is from before there were
  provisional persons and its member has not been back). Linked to somebody in the record they did not choose themselves, it is **not** settled: at their next request `GET /api/setup`
  is `{state: "confirm-identity", settled: false, identity: {mode: "confirm", person}}` and they answer
  "Is this you?" once. Declining a claim answers with `request`, the id of the request made of it. `409 already_linked` when the account was linked meanwhile, `409 person_taken` when the person has another account, `409 conflict` when it could not be done for any other reason (nothing is changed),
  `409 already_decided` also while another administrator is deciding it. (No: the link goes and the
  administrators get an `identity-declined` notice; the person row stays for them to deal with.)
  A notice goes when the request, link or contribution it announced has been decided, or the contribution is in the queue no more.
  `GET /api/admin/notices` → `{notices: [{id, at, type, accountId, personId?, refId?, added?}]}` (`type`:
  identity-declined, identity-self-confirmed, identity-request, contribution, and `import-held` with `held`);
  `POST /api/admin/notices/{id}/dismiss`. Notices are shown on the admin pages; nothing is emailed.
- Contributions: `GET /api/admin/contributions?status=pending|approved|declined` → `{contributions: [{id, status,
  note, created, decidedAt, by: {sub, name, email, gone?: true}, personId, personName, events, pictures}]}`;
  `POST /api/admin/contributions/{id}/decision` `{decision: "approve"|"decline", note?, events?: [ids],
  pictures?: [ids]}` → `{id, status, events, pictures, remaining, decided}`. Approving names the entries that were
  on screen (`400 entries_required` without `events` and `pictures`); declining without them declines the whole.
  Only the entries named are decided, and what was added since goes on waiting (`400 invalid_input` when
  one is not part of it any more, its member having changed or deleted it, or none is named): they move to a contribution of their own that carries the decision
  (`decided` is its id), and `remaining` entries go on waiting under `id`; when none remain, `id` itself is
  decided. In the queue an entry an administrator has hidden has `hidden: true`.
- People: `GET /api/admin/people?q=&limit=` → `{total, people: [{id, name, years, rel, living, minor, died}]}`;
  `GET /api/admin/people/{id}` → `{person, names: {given, middle, surname, birthMiddle, birthSurname}, hidden, hiddenFields,
  parentLinks, childLinks, partnerships, linkCitations, account}`; `POST /api/admin/people` `{person: {name, …},
  reason?}` → `{person}`; `PATCH /api/admin/people/{id}` `{fields?: {…}, names?: {given?, middle?, surname?,
  birthMiddle?, birthSurname?}, reason?}` → `{person, names}`; a part of `born`, `died` or `buried` sent as `null` (or `""`)
  is cleared and the rest of the field kept (`{fields: {born: {p: null}}}` keeps the date; the field goes when
  its last part does). `GET /api/admin/people/{id}` also has `media: [{id, caption, kind, origin, hidden}]`, the
  pictures the person is in. `POST /api/admin/people/{id}/merge` `{into, reason}` → `{merged: {into, removed,
  moved}}`; `{into, dryRun: true}` (no reason needed) → `{merged: {into, removed, moved, dryRun: true, person}}`:
  the merge is carried out in a transaction that is then undone, so the counts and the person it would leave
  are exact and nothing changes. What members sent about the one that goes (`moved.contributions`) is about the one that is kept, with
  how it was decided; what waits there and here from the same account is one contribution.
- Links: `POST /api/admin/links` `{childId, parentId, kind?, grade?, possible?, evidence?}`; `PATCH`/`DELETE
  /api/admin/links/{child}/{parent}` (a `DELETE` of a link, a partnership or a citation takes an optional reason,
  as `?reason=` or a JSON body `{reason}`; the citations that go with a link or a partnership are kept with the
  entry and come back when the removal is undone, where their sources are still in the record); `POST /api/admin/partnerships` `{a, b, kind?, startDate?, startPlace?,
  endDate?, endReason?, grade?, evidence?}`; `PATCH`/`DELETE /api/admin/partnerships/{id}`;
  `GET /api/admin/links/unsourced` → `{parentLinks, partnerships, totals}`: the first 2000 of each, by name; with
  `limit` (100 unless said, at most 200), `offset` or `list=parentLinks|partnerships`, that many of each list from
  there, or of the one named (the other empty). `totals` always counts all. The page reads 100 of each and more of
  either with "Show more".
- Sources: `POST /api/admin/sources` `{title, url?, kind?, says?, quote?, checked?, heldBy?, reference?}`;
  `PATCH /api/admin/sources/{n}`; `POST /api/admin/sources/{n}/files` `{uploadId, page?}` (an **approved** upload
  becomes a scan of the source; `409 not_approved`); `PATCH /api/admin/source-files/{id}` `{page}`;
  `PATCH /api/admin/sources/{n}/files` `{order: [fileId, …]}` → `{ok, moved}` (the files named become pages
  1, 2, 3… in one request; `400 invalid_input` for a file of another source or one named twice);
  `POST /api/admin/citations` `{source, personId | eventId | partnershipId | childId + parentId, note?}`;
  `DELETE /api/admin/citations/{id}`; `GET /api/admin/source-copies` and `POST /api/admin/source-copies/{n}/retry`
  ("Pages cited on the site", under "Saved copies").
- Hide and remove: `POST /api/admin/hide` / `unhide` `{kind, id, field?, reason}` (`reason` required to hide),
  `kind`: person, field, media, event, source-file, upload, suggestion, account (an account is disabled) →
  `{kind, id, hidden}`. `POST /api/admin/remove` `{kind, id, field?, reason}` for person, field, media, event,
  source-file, account → `{removed: {kind, id, versions, detail}}`: the rows go, every stored version of the
  files goes, earlier change-log entries lose the content, and the audit entry keeps who, when and why.
  (`/api/admin/uploads/{id}/remove` and `/api/admin/suggestions/{id}/remove` as before.) `GET /api/admin/hidden`
  → `{people, fields, media, events, sourceFiles, uploads, suggestions, journeys}`, each entry with `hiddenAt`,
  `hiddenBy` and `reason` (the reason given when it was hidden); `media` entries have `people: [{id, name}]`,
  `events` are `{id, personId, name, kind, date, place, text, origin}`.
  A hidden person, field, picture, event or source file is in no answer to a member (HTTP or MCP).
- **A number is of what may be seen.** Every count an answer or a tool gives (what rests on a source, the people of a
  branch, the site's own numbers in `/api/meta`, totals of lists, the sets a member has sent) is the one of a record that
  the hidden thing is gone from. The data build's numbers (`ancestors`, `generations`, `walls`, `earliestYear`,
  `earliestLeadYear`, `kept`) are counted again from the record whenever it is read; its `added` is not served.
  `test/hidden.test.ts` compares every number of every answer while a thing is hidden with those after it is removed.
- **What a hidden field covers** (`db/hidden.ts`, which every read asks; the record in memory carries the hidden
  fields as `Snapshot.hidden`). It is the fact, wherever it is kept: `born`, `died` and `buried` with their rival
  values (`alternates`), and with `born` or `died` hidden the line of years says only what the other gives; `aka`
  with every other name (the research's files' and those added on the site); `lived` with every home, on the map
  and in the year view too; `timeline` with every line of it, those the person added about themselves included
  (an office, an election and the like are hidden on their own); `spouses` with the partnership on both partners'
  pages; `parents` (foster parents too), `leadParents`, `adoptive` and `steps` with the link on the parent's page;
  `media` with the person's name on each picture; `photo` with the crop. A field's sources go with it. A step-parent
  the research has by a marriage (`steps[].via`) is left out with the person they married, that marriage, or the
  child's parents (one recorded on the site stays, without `via`), and `relVia` with the person it names or the
  marriage to them: in the index, whole and in parts, and on the person's page. With `died` goes the end of a
  marriage that death ended, on both pages. What the research wrote a person is to the root children (`rel`, `gen`,
  `side`, `possible`, `stepGen`) goes where only a hidden link joins them. What people are to whoever is looking,
  their ancestors, Home's numbers and the words of addresses ("People a few at a time") are worked out from what is
  left, so they need no rule of their own. An id is not changed, though it may have been made from a year. A home
  hidden on its own leaves the line of homes. Words written elsewhere that happen to say the same (a biography, a
  chapter, a source's own title, a tag's label) are not the field: they are hidden or changed where they stand.
- **The changes kept with a page** hold copies of what they changed. A member's history, inbox, suggestions, sets
  and reports leave out what is hidden (`core/hidden-changes.ts`): a change of several fields keeps the others, any
  other change goes whole, and one that itself took a thing off the site stays as the news that it went
  ("Removed a journey"), without what the thing was. Administrators still see what is hidden.
- **Naming someone hidden.** An id sent in a change (a traveller, someone in a picture, a link, a card, a relative) is
  checked against what the site shows, and only then is put back what the sender was not shown: someone hidden is
  answered for as an id nobody has, on that journey, in that picture or linked to that person or not. A list sent back
  without them takes none of them off.
- **What a story shows and names** (`core/unseen.ts`). A story and a life story point at pictures, people and journeys
  by id, and a picture's id is made from its file name. Wherever such a text is handed out (the story, its version,
  `get_story`, the page, the profile editor, `get_person_for_update`, the changes kept with a page) a picture or a card
  of something hidden, removed or not in the record is left out with its caption or note, a link to such a person is
  its words, and a hidden cover is not named. Whoever writes a new version was not told of these, so a version that
  lacks them does not take them out: writing it puts each back where it stood (a picture or a card after the block it
  followed, a link on its words where they still stand), and the cover and the hidden people of the story's own list
  stay. An empty `hero` clears a cover that was shown; another `hero` replaces one that was not. Shown again, all of
  it is in its place. A story's `version` is of what is shown, so hiding something in it makes another version. A
  waiting draft that shows a picture hidden since is published without it.
- **Removing for good** (`core/removed.ts`) takes away exactly what hiding hides, so nothing comes back into sight
  when the hiding mark goes: the record's value; the rows beside it (names, homes, links that were turned down too,
  rival values, the citations with their notes); the value a site mark remembers; what suggestions kept of it (one
  about nothing else keeps its sender, dates and decision and reads "Removed for good by an administrator"; one still
  waiting is closed), with the scans sent with it, their stored files too, as `POST /api/admin/uploads/{id}/remove`
  removes one (`detail.attachments` says how many; `attachmentsLeft` those the store did not give up, which stay hidden
  and go with the next removal; a scan already filed under a source is a file of that source, and is removed as one); and what the change log kept, of every earlier wording. A person goes with their work, ties,
  rival values and end-of-line file, and from the lists of others. Kept: the audit entry, shared places
  and branches, and prose elsewhere. A value given to the field afterwards is new, and shown.
- **The import** reads the audit entries of removals and leaves out what they name (each a line of its report), so
  the research's files may go on saying it; a removed partnership is left out of both people's records. A hidden
  line of the timeline or of the homes is followed by its words when the list changes (they are known by their
  place), or by its date when it is reworded; a hidden milestone, work or enslaved record the research rewords
  stays hidden. One that was *removed* and is then reworded has a new id (it is made from the words), and is held: the
  audit entry of the removal has a `like` (`db/likeness.ts`), salted hashes of the person with the title as it is
  compared (lower case, no accents or punctuation) and of the person with the kind and the year, and an entry of the file that is new and like
  one of them is not made. It is counted by kind in the import's report (`structured.held`, with its place in the file)
  and in an admin notice, `import-held` `{held: {milestones: 1}}`, once for the same entries. An administrator who wants
  it adds it on the person's page. The same holds for a record deleted with `/api/admin/facts/{type}/{id}/delete`
  (work, for one), until that is taken back: it does not come back by its id either. One reworded in its title *and* its
  year or kind is not known again.
- What the admin pages read by id (never to members or assistants): `GET /api/admin/names?people=&pictures=` (at
  most 100 of each, ids separated by commas) → `{people: [{id, name, hidden, years?, living?, born?: {d}}], pictures:
  [{id, caption, hidden}], branches: [{id, label}]}`. Someone hidden from members is named, with `hidden: true` and
  nothing else; an id that names nobody (removed for good) is left out. For an administrator linked to nobody:
  `GET /api/admin/pictures?q=&ids=&limit=&offset=` → `{total, offset, pictures}` (those members can see, searched as
  `GET /api/pictures?all=1`); `GET /api/admin/sources?q=&limit=&offset=` (as `GET /api/sources`) and
  `GET /api/admin/sources/{n}` → `{source (with heldBy, reference), citedBy (the first 100), citedCount, files}`.
- Change log: `GET /api/admin/changes?table=&row=&before=&limit=` → `{changes: [{id, at, by, actor, table, rowId,
  action, before, after, suggestionId, reason, undoneAt, undoes, canUndo}]}`; `POST /api/admin/changes/{id}/undo`
  `{force?, reason?}` → `{undone, table, rowId}` (`409 already_undone | not_undoable | changed_since`); the
  reason is kept on the undo's own entry. What the import wrote is `canUndo: false` and answers
  `409 not_undoable`: it is changed in the research files, or hidden.
  `GET /api/admin/audit?month=` as before, now from the same table.

### What the browser app must change

`POST /api/auth/confirm` needs `password`; `login` may answer `{next: "password"}` → a "choose a new
password" step posting to `/api/auth/new-password`; `403 not_confirmed` is gone. After sign-in read
`user.settled`/`user.setup` and run the setup (`/api/setup*`) before any data call; an unlinked admin gets
the admin pages. Invites must send `expiresDays` (1–30). The Users page: `unlinked`, `status`
`PENDING`/`UNLINKED`, `lastSeenAt`, link / re-link / unlink / confirm, `409 last_admin`. New admin pages:
contributions, identity (self-confirmed links and requests), notices, people and links editing, unsourced
links, source files, hide/remove, the change log with undo. New member pages: the setup, "my story"
(events, pictures with crop), the life view, link evidence and source files on a profile.
`GET /api/me` no longer reports a pending self-chosen link except for `self-confirmed`.

## The member pages: any starting person, the family in time, chapters as blocks, picture tags

Everything here is for a signed-in member whose identity is settled (the same gate as every data
route). Errors are `{error, message}`. Ids are the record's person, picture and chapter ids.
`PersonBrief` is `{id, name, years, sex?, living?: true, photo?}`: `years` as described under
"Lifespans", `living` present (true) for the living, children included, `photo` a
`/api/media/file/<name>` path.

### Lifespans of the living

Wherever a person is returned (`/api/index`, `/api/people/{id}`, `/api/search`, `/api/tree`, every
`PersonBrief`, the service and places-to-visit lists, the MCP tools), a living person whose birth year
is on record has `years` of the form `"1961 – now"` (a space, an en dash, a space). The living flag is
unchanged: `living: 1` (and `minor: 1`) on person records, `living: true` in a `PersonBrief`. Without a
birth year `years` stays as the record has it (usually `""`): nothing is made up. Someone expected and
not yet born keeps the text the record gives ("expected Jan 2027"). The stored column is untouched;
the administrators' edit form (`GET /api/admin/people/{id}`) shows what is stored.

**After a change on the site.** When a person's date of birth, date of death or living flag has been
changed on the site (`born.d`, `died.d` or `living` marked in `site_fields`), `years` is composed when
it is served from the current values, with the static build's wording (`core/lifespan.ts`, mirroring
`tools/build.ts` `lifespan()`): "1934 – 1967", "b. 1934", "d. 1967", with "bef.", "aft.", "c." and "bp."
kept; the living in the form above, a child included. A birth written "Expected …" is shown as written
until a real date replaces it. A date of death entered on the site ends the living form even if the
flag was not taken off. When neither date gives a year, the research's words stand only if the dates
replaced on the site gave none either. A `years` set by hand on the site after the last such change
stands. Because the line is derived from fields the import keeps, a later import cannot bring the old
words back. Someone whose dates were never changed here has exactly the research's words.

### Start from any person

- `GET /api/tree/relative?from={personId}` → `{etag, from: PersonBrief, count, people: {"<person id>":
  {gen, label, side, proven}}}`. `from` defaults to the caller's own person (`400 from_required` when the
  account has none); `404 not_found` for an id that is not in the record. One entry for every person
  **connected** to the starting person, the starting person included: a blood relative, the husband or
  wife of a blood relative, a blood relative of the starting person's own husband or wife, a step-parent or
  stepchild, or the child of a step-ancestor by another marriage ("Step-brother", "Step-great-aunt"). Anyone
  further off (an in-law's own family, someone with no link on record) is not in `people`.
  - `gen`: generations above the starting person, for everyone listed (not only the direct line). Parents 1, grandparents 2, children −1,
    grandchildren −2; brothers, sisters, cousins and spouses 0; a first cousin once removed is 1 or −1.
    A person married in has the generation of the relative they married.
  - `label`: what the person is to the starting person, first letter capital, in the words of
    `GET /api/relationship`: "Great-grandmother", "2nd cousin once removed", "Wife of great-uncle",
    "Earlier husband of grandmother", "Step-3rd great-grandmother", "Half-brother", "Former husband". The
    starting person is "Starting person" (show "You" when `from` is the member).
  - `side`: `"p"` the father's side, `"m"` the mother's side, `"b"` both (full brothers and sisters and
    their families), `"r"` the starting person and their descendants, `"s"` the family of the starting
    person's husband or wife, `null` when the starting person's parents do not say. A person married in
    takes the side of the relative they married.
  - `proven`: `false` when the link holds only if a possible, unproven parent is the parent; the label
    then begins "Possible …". Proven links are looked for first.
  The answer is worked out in the in-memory index once for each starting person and kept until the
  record changes (the 60 most recently used starting persons per record, at well under 1 MB each for 50,000
  people: what is said of each person is a two-byte entry in one table all the views share). It carries an `ETag`
  (`"<record etag>-rel-<person id>"`); send `If-None-Match` and expect `304`. About 150 kB for the
  whole tree from a root child, a few milliseconds to work out (one pass over the tree, not a walk per person).
  A step link recorded with no marriage to a parent connects them too, with no `side` of its own (that of the
  relative they also married, when there is one).
  The stored root-relative values (`gen`, `rel`, `side` on each person) are unchanged and are what the
  static build uses. What the server itself says to a member about people (the assistants' tools) is read
  from this view (`core/relative.ts` `viewerOf`), except that `gen` is then given on their direct line only. For the configured root this route gives the same generation numbers; the words
  can differ where the stored text names a spouse ("Wife of <name>").
- **Side colours in the app.** The colour of a person (oak the father's side, autumn the mother's, gold the
  own line) is the starting person's (`A.side`): worked out in the browser while everyone is held
  (`web/src/kinship.ts` `sidesFrom`), else as the server gives it, by the definition of `side` above, so a cousin sees their own sides and the Tree page's person
  sees theirs. `"b"` is coloured as the own line. A husband or wife takes the side of the relative the words
  go through; the starting person's own husband or wife, that family, and anyone with no link are a neutral
  grey (`side-n`). Someone who is not in the people index keeps the record's stored side. The static build's
  "Side of the family" filter follows the same function. Family-line and story headings keep their stored side.
- `GET /api/me/start` → `{start: PersonBrief|null, chosen: boolean, own: PersonBrief|null, recent:
  [PersonBrief]}`. `start` is the person the member chose, else their own person (`chosen` says
  which); `recent` their earlier choices, newest first, at most 8, their own person never among them.
- `PUT /api/me/start` `{personId}` → the same shape. `personId: null` (or the member's own id) goes
  back to their own person and leaves `recent` as it is; any other id becomes the start and moves to
  the front of `recent`. `404 not_found` for an id that is not in the record. `PUT` needs the `X-FH: 1`
  header like every write.
- `GET /api/me/family` → `{person: PersonBrief|null, children: [PersonBrief & {children:
  [PersonBrief]}]}`: the member's own children and, inside each, that child's children, eldest first
  (unknown birth years last). For the switcher.

### The family in time

- `GET /api/times?year=YYYY` (1000 to the current year, else `400 bad_request`) →
  `{year, people: [TimesPerson], events: [TimesEvent], service: [TimesService]}`.
  - `TimesPerson`: `{id, place, cc, rg, lat?, lon?, basis: "home"|"birthplace", since?, guess?: true,
    assumed?: true}`. Everyone alive that year: born in or before it and not dead by it. Where no death
    year is on record, someone marked living counts up to the present (at most 110 years) and anyone else
    for 80 years from birth, marked `assumed`. People without a birth year, and people who are only leads
    (`possible`, or status `lead` or `rejected`), are not listed. `basis: "home"`: the latest dated home at
    or before that year (a residence with a year and a place), with `since` its year; otherwise
    `"birthplace"`. `place` is the place as written (town level), `cc`/`rg` the modern country and region
    (`""` when not known), `lat`/`lon` only when the place has coordinates, `guess` when the birthplace is
    the build's guess. Names are not repeated here: join to `/api/index` by `id`.
    A home the research lists without a year is not used (nothing is placed at a guessed year); a year
    written beside a home in the research ("Millbrook (1900 census)") dates it.
  - `TimesEvent`: `{id, title, kind, from, to, country, region, summary, url, importance, scope:
    "world"|"country"|"region", people}`: the shared-timeline events in force that year (`from ≤ year ≤
    to`) that are world-wide or lie where at least one listed person was; `people` is how many of the
    listed people were inside its area. Most important first.
  - `TimesService`: `{id, person, via?, name, war, label, side, branch, unit, rank, from, to, grade}`:
    service records whose years cover that year (`from`/`to` are years; `person` is null for a relative
    without a profile, then `via` is the profile it is shown on).
- `GET /api/times/eras` → `{eras: [Era]}`, earliest first. `Era`: `{id, kind, title, from, to, source:
  "service"|"history"|"both", history?, people, records?, span?: 1, country, region, summary, url,
  importance}`. `source: "service"` is a war or era of the family's service records (`people`: how many
  people served; `records`: how many records; `span` for a long stretch of militia or peacetime service;
  `to` may be null). `"history"` is an event of the shared timeline (`people`: family members alive at
  some point while it lasted who were born or had a dated home inside its area; world-wide events count
  everyone alive then). `"both"` is a war that is in each list, shown as one band with the family's
  years and count and the timeline's description; `history` is then the timeline event's id (the id
  `GET /api/times` lists it under). A war of the service records nobody is recorded under is not listed.
- `GET /api/places/alive` → `{v: 1, step: 10, from, to, rows: [[decade, cc, rg, flags, n]]}`: everyone
  alive, by decade and place, as nameless counts, so Play needs no request per frame. Each decade is
  sampled at its first year (1850 for the 1850s) with the same rules as `/api/times`. `flags`: 1 the
  place is a guess, 2 a direct ancestor, 4 a dated home rather than the birthplace, 8 the lifespan was
  assumed. An empty `cc` is someone alive whose whereabouts are not known. `GET /api/places/births` is
  unchanged.

`kind` of a shared-timeline event is one of `war`, `migration`, `settlement`, `epidemic`, `law`,
`disaster`, `politics`, `religion`, `economy`, `other` (the last three before `other` came with the
seed file). The events are general history, seeded from `db/seed/historical-events.json`; nothing in
that table is about the family. `GET /api/service` and `GET /api/visit` are unchanged in shape; their
entries now come from tables (docs/database.md).

### Chapters as one markdown document

A chapter's text is one markdown document (`fh.story.body_md`), with
headings, quotes with their attribution, pictures of the record, cards for people, places to visit and
journeys, links to people and source marks `[^n]`. **The grammar is the header of
`services/api/src/core/story-md.ts`**, which the server checks and the site's editor writes. The life story
on a person's page is written in the same format ("Life story in one document").

`GET /api/stories` lists the chapters without their text, each with `minutes` (to read it, at about 220
words a minute, at least 1) and `places` (at most 12: the places of its place cards and of its map, from
`story_place`; when it has neither, the towns of the places to visit that concern its people).
`GET /api/stories/{slug}` → 

```
{ slug, order, branch?, side?, kicker?, title, dek?, hero?, people: [ids],
  format: 3, markdown, version, mentioned: [ids],
  refs: { people: {"<id>": PersonBrief}, media: {"<id>": Media}, visits: {"<id>": VisitEntry},
          journeys: {"<id>": JourneyBrief}, sources: {"<n>": Source} },
  sources: [Source], generalSources: [n], minutes,
  rev, as, cast: [PersonView] }
```

`people` is the chapter's own list; `mentioned` are people a card or a link in the text names who are
not in that list. `refs` holds everything the text points at that is in the record; a picture, a person or a
journey that is not (hidden, removed, or never there) is not in `markdown` or `hero` either ("What a story shows
and names"). `version` is a short hash of the title, dek, kicker, hero, listed people and text as they are shown,
and of the general sources when there are any. `sources` is every source the chapter rests on: those its text marks, in the order it first marks
them (the first is the reader's 1), then those of `generalSources`, which it draws on as a whole and marks
nowhere. Only what is in the record.

The research still writes typed blocks (`fh.story.body`: `heading`, `text`, `quote`, `figure`,
`person`, `place`, `journey`, `timeline`, `map`; older `h`/`p`/`fig`/`q`/`people` are converted). A row
without `body_md` reads as its blocks converted (`blocksToStoryMd`), the import fills the column, and
drafts sent with `body` blocks are still taken for one release. A timeline becomes a heading and a list
of dated lines, a map a heading and a list of places (country and region codes are not written). A
`[^12]` in a block's words is a source mark, and a block's `src: [n]` is marked after its text (after the
words of a quote, the caption of a picture), except one the text marks itself; `\[^12]` is words.

**Drafts.** `POST /api/suggestions` `{kind: "story", summary, details?, sources, story, base?}` where
`story` is `{title, markdown, slug?, kicker?, dek?, branch?, side?: "p"|"m", hero?, people?: [ids]}`.
The draft is checked: every person, picture, place to visit, journey, branch and source number must be
in the record, at least one paragraph, at most 60,000 characters; `400 invalid_story` with a message
that names the line. `base` (the `version` read) makes it a new version of the chapter `slug` names:
`409 changed_since` when that is not the current one. `sources` may be left out then (by an assistant
only when the new version adds nothing). Without `base` the draft is a new chapter, and a `slug` naming one
that is there is refused (`409 changed_since`: read it, and send its `version` as `base`). A draft from before
that rule which names a chapter and no `base` is `stale` in the review, and is published over the chapter only
with `acceptCurrent`.

**The site's editor.** `POST /api/stories` `{title, markdown, kicker?, dek?, hero?, people?, summary,
sources?, generalSources?}` and `PUT /api/stories/{slug}` `{version, markdown, title?, kicker?, dek?, hero?, people?,
summary?, sources?, generalSources?}`. An administrator's is published at once (change log, `updated_by`) →
`{published: true, story}`; a member's becomes a waiting suggestion → `{published: false, suggestion}`
(`summary` required; `sources` required for a new chapter). A field left out stays; an empty `kicker`,
`dek` or `hero` clears it (kept in a draft as `story.clear: ["kicker", …]`). A stale `version` →
`409 changed_since` with `currentVersion`.

**Sources that come with a story** (`core/story-sources.ts`). Wherever a story is sent, `sources` is a list
of `{ref?, title, url?, citation?, quote?}` (at most 20), and the text may mark one by its `ref`: `[^mill-deed]`,
where a source of the record is `[^12]`. A `ref` matches `[a-z][a-z0-9-]{0,31}`. Every such mark needs a
source with that `ref`, each `ref` is used once, and a source no sentence marks is a **general source**, one
the story draws on as a whole. `POST` and `PUT /api/stories` and a draft's `story` also take `generalSources: [n]`,
the whole new list of the record's sources (left out: as it is; `[]`: none).

A mark by `ref` exists only in a draft. Publishing (an administrator's save, or an approval) makes each
listed source a source of the record in the transaction that writes the story: the record's own when one has
the same address (spelt as a browser spells it, without the fragment and slashes at the end; of several, the
one spelt exactly so, then the one of the same title, then the lowest number), else the same title and
citation (case and spacing aside; when neither has a citation, only if neither has an address), else a new
one, numbered from the site's range, `from: "site"`, logged with `detail: {story, author}`. The marks become
`[^n]`, and the unmarked sources join `generalSources` (one the text marks leaves it). So the same sources
sent again add nothing. While a suggestion waits its marks and sources stay as sent, and declining it adds
nothing to the record. A suggestion of kind `story` that is not published carries
`newSources: [{ref?, title, url?, citation?}]` wherever it is given (its sender's `GET /api/suggestions` and
the answer to sending it, the administrators' lists), and so does `story-diff`. An administrator's edited
`story` may use the marks of the sources that came with the draft.

Refusals, all `400` with nothing written: `invalid_story` for the text (`line 3: the mark [^deed] has no
source. …`, `line 1: source 99 is not in the record.`, `line 1: [^Mill Deed] is not a source mark. …`, a
source written out under its mark as `[^deed]: …`, `generalSources: source 99 is not in the record.`);
`invalid_source` for a listed source, by its place (`sources[1]: the ref "mill-deed" is given to another
source too. …`). None at all where one is needed is `invalid_suggestion`, as for every suggestion. Taking
back the change that made a source is refused while a story rests on it (`409 in_use`).

**New pictures of a story** (`core/story-pictures.ts`). Both routes also take pictures that are not in the
gallery yet: uploaded as any picture is (`POST /api/uploads`), written `![caption](upload:<upload id>)` in
the text (or `hero: "upload:<upload id>"`), with what is known of each in `pictures: [{uploadId, caption?,
date?, place?: "town"|{name, cc, rg?}, people?: [ids], page?, credit?}]` (all optional; at most 10 new ones at a time).
`upload:` exists only in the request. Before anything is stored each upload is made a picture as one added
on a person's page is: re-encoded without metadata, a row of `fh.media` with `review = 'pending'`, and the
reference rewritten to `picture:<its id>`. An administrator's save keeps them in the transaction that
publishes the story. A member's wait with the draft, in `proposed.pictures: [{id, caption?, date?, place?,
people?, w, h}]`; the sender and the administrators open them at `/api/story/pictures/{id}/file`, nobody else
can, and they are not in `GET /api/media`. Approving keeps those the approved text (or cover) shows and drops
the others; withdrawing or removing the suggestion drops them; one turned down keeps them, for its writer to
change and send again (`picture:<id>` of a waiting picture is accepted from the member whose draft holds it).
An assistant cannot approve a story that brings new pictures (`needs_person`). Refusals: `400
invalid_upload` (not the sender's, not whole, not a JPEG or PNG), `400 street_address`, `400 invalid_person`.

**Deciding.** `POST /api/admin/suggestions/{id}/decision` `{decision: "approve", note?, story?,
acceptCurrent?}` publishes the administrator's edited `story` when given, else the draft. A new chapter
gets the slug made from its title (`-2`, `-3` … when taken) and goes after the others; a draft for an
existing chapter replaces its text and keeps its place, and whatever the draft leaves unsaid. A new
version whose `base` is no longer current is refused (`409 changed_since`) unless `acceptCurrent`.
`story_person`, `story_place` and `story_journey` follow the text, in the same transaction (the places of
a chapter's older map stay while the text still names them); `body` is emptied. `GET /api/admin/suggestions/{id}/story-diff` → `{slug, replaces, baseVersion, currentVersion,
stale, researchWaiting, newSources, diff: {fields: [{name, before, after}] (`generalSources` among them, as numbers), blocks: [{op: "same"|"added"|"removed"|
"changed", before?, after?}], words: {before, after}}}`, against the chapter as it stands.

**The address of a story** (`db/story-moves.ts`). `/stories/<slug>` is made from the title, as `slugOf`
makes it, with `-2`, `-3` … when another story has or had that address. When a title changes on the site (an
administrator's save, or the approval of a change that changes it) the address follows in the same
transaction, logged as `move` before the change itself (`before: {slug}`, `after: {slug}`). A title that makes
the same address, or none, moves nothing, and neither does a save that leaves the title alone.

- Every former address keeps working, straight to the current one however often the story has moved. It is
  never given to another story; the story itself may come back to it.
- `GET /api/stories/<former>` answers `200` with the story, whose `slug` is the current one; the app puts that
  in the address bar in place of the former (no step in the history), on the story's page and in its editor.
  The read-only build does the same from `was` in `stories.json`. `PUT /api/stories/<former>`, `get_story` and
  `update_story` take a former address too and answer with the current one.
- Lists and links give the current address only. A suggestion that names a story by an address it had
  (`story.slug`, a pitch's `relatedStory` and `writtenAs`) is given, and decided, with the current one. A
  draft that waits and still carries the title the story had at that address leaves the new title alone; it is
  held to its `base` as ever, and a changed title is a new version.
- `currentStorySlug(q, slug)` gives the current address for any address (null: no story has or had it).

**Pitches.** `{kind: "story-pitch", pitch: {pitch, why, people?, drawsOn?, opening?, relatedStory?}}`:
an idea, no source. Stored as `proposed.pitch`; approving it only marks it wanted. A draft may carry
`pitchId`; publishing it sets `proposed.pitch.writtenAs` (the slug) and `writtenBy`.

**The import** never writes over a chapter whose text was changed on the site: the research's new text
waits in `fh.story.body_md_research`, and the report counts it (`siteKept.chapters`). It never writes a
chapter's general sources, and reports a chapter that marks a source number the record does not have.

A chapter the research wrote and the workspace no longer has is taken off the site: the import hides it
(`hidden_at`, `hidden_by = 'import'`; the row, its address and its text are kept) and counts it
(`stories.removed`). It is shown again when the workspace has it again. A chapter that was changed on the
site stays and is reported instead, and a workspace with no chapter at all retires nothing.

A chapter whose file has another `slug` and names the one it had in `was` ("A chapter that moved") is moved,
not hidden and made anew (`stories.moved`): its text and links go with it, a text changed on the site
included (the research's waits beside it, when more than the address is new). Moves are made before the rest
of the import is worked out, one transaction each; importing again moves nothing. An address changed on the
site stands, whatever the file's `slug`, until `was` names that address itself; the file's `slug` then leads to
the story too. A chapter whose `slug` is another chapter's former address is left out and reported.

`GET /api/people/{id}` gains `stories: [{slug, title, kicker}]`: the chapters the person is listed in,
shown on a card in, or named in the text of.

### Picture tags by selection

A tag says a person is in a picture, optionally where. There is no automatic matching of faces
anywhere: a tag exists only because somebody chose a person.

- `GET /api/media/{id}` → `{media: Media, tags: [Tag], pending: [PendingTag], declined: [DeclinedTag]}`;
  `404 not_found` (`PendingTag` and `DeclinedTag` in full under "Tag requests" below).
  `Tag`: `{person: PersonBrief, region: {x, y, w, h}|null, label: string|null, order: number|null}`.
  `region` is in fractions of the picture's width and height from its top left corner (0 to 1);
  `label` is what is written there (a name on a headstone); `order` is the place in the row from left
  to right, 1 first. Tags are listed in `order` where it is set, then in the order the people were
  listed. `media.people` stays in listed order. `PendingTag`: `{id (the suggestion), op: "add"|"move"|
  "remove"|"replace", person: PersonBrief|null, replaces: PersonBrief|null, newPerson: NewPerson|null, region,
  label, order, mine, created, candidates?}`: the caller's own tags waiting for an administrator; an
  administrator sees everyone's (`mine` false for other people's).
- `POST /api/media/{id}/tags` `{personId, region?: {x, y, w, h}|null, label?: string|null, order?:
  1..200|null}` adds a tag (for someone already tagged: sets what is given).
  `PATCH /api/media/{id}/tags/{personId}` `{region?, label?, order?}` moves it (at least one field;
  `null` clears). `DELETE /api/media/{id}/tags/{personId}` removes it.
  An administrator's request applies at once: `200 {applied: true, rev, media, tags, pending}` (`rev`: the record's
  version after it, so that what the page asks for next is read from no older one). A member's
  becomes a suggestion of kind `tag`: `202 {applied: false, suggestionId, media, tags, pending}`, the
  tag unchanged and the request in `pending`. Errors: `400 invalid_tag` (a region not inside the
  picture or narrower than 0.5 %, a label with markup, a bad order, nothing to change), `404 not_found`
  (picture, person, or no such tag to move or remove), `409 nothing_to_change`, `409 already_pending`
  (the member already has a request for that person in that picture), `429 too_many_pending`.
  A tag request needs no source and is not subject to the research-scope rule; an administrator decides
  each one through the ordinary queue (`GET /api/admin/suggestions` shows `kind: "tag"` with
  `proposed.tag = {op, mediaId, personId, region?, label?, order?}`; approve or reject with
  `POST /api/admin/suggestions/{id}/decision`, a rejection with its reason in `note` (required for tags,
  below); `409 conflict` when the tag can no longer be applied as asked). `POST /api/suggestions` does not accept `kind: "tag"`.
- Removing the tag of the person whose portrait is cut from the picture takes them off the picture's
  list of people and keeps the portrait.
- `GET /api/people/{id}`: `media` (the person's pictures, as before) now carries `tag: {region, label}`
  on a picture where that person has a region or a label.
- An import never moves or removes a tag made on the site.

### Tag requests: "this is someone else", someone not in the tree yet, and a reason when turned down

A confirmed member's tag applies at once (`200`, as an administrator's), unless it names somebody else who has an account: that one waits for them or an administrator.

Owner's request (25 Dec 2026): "this is someone else" is one request; someone not in the tree yet can be
named, with a quick profile; turning a request down sends a reason. Storage is the suggestion row as
before (`kind: "tag"`, `proposed.tag`, docs/database.md); no migration. Names are still only ever given by
people: nothing here proposes, matches or guesses anyone.

**Shapes.**
- `NewPerson` (someone not in the tree yet): `{name, born?, died?, sex?, living?, relative?, note?}`.
  `name` 2–120 characters of plain text (no `<` `>`); `born` / `died` date text as the forms send it, at
  most 120 characters ("about 1920", "1924", "14 March 1924"); `sex` `"M"|"F"|"U"`; `living: true` only when
  the member says they are alive (refused with a `died`); `relative: {relativeId, relation}` with `relation`
  one of `parent` (they are a parent of the relative), `child`, `spouse`, `sibling`, `other`; `note` at most
  300 characters of plain text, how the member knows. Other fields are ignored.
- `PendingTag` (in `pending` of `GET /api/media/{id}` and of every tag answer): `{id, op, person, replaces,
  newPerson, region, label, order, mine, created, candidates?}`. `person`: the person to be tagged (for a
  replace, the right one), `null` for someone new; `replaces`: for `op: "replace"`, the person the box names
  now, else `null`; `newPerson`: the proposal as sent, else `null`; `region` / `label` / `order`: what the
  request sets (`null` also when it leaves the value as it is). `candidates` (administrators only, with
  `newPerson`): `LikelyPerson[]` as identity requests give them (`{personId, name, born, died, living, minor,
  parents, hasAccount, match}`), people of exactly that name first (`match: "name"`), at most ten.
- `DeclinedTag` (in `declined` of `GET /api/media/{id}`): the caller's OWN requests about that picture that
  an administrator turned down (not those they withdrew), newest first: `{id, op, person, replaces,
  newPerson, region, label, order, created, decidedAt, note}`, `note` being the reason. Nobody else's are
  ever listed; for an administrator it is their own too (theirs apply at once, so it is normally empty).

**A member's calls** (each waits as ONE suggestion: `202 {applied: false, suggestionId, media, tags,
pending, declined}`; an administrator's applies at once: `200 {applied: true, personId?, media, tags,
pending, declined}`, `personId` being the person made when the call named someone new):
- Tag someone in the record: `POST /api/media/{id}/tags` `{personId, region?, label?, order?}` (as before).
- Tag someone not in the tree yet: `POST /api/media/{id}/tags` `{newPerson: NewPerson, region?, label?,
  order?}` (no `personId`). An administrator may add `allowDuplicate: true`.
- "This is someone else": `POST /api/media/{id}/tags/{personId}/replace` `{personId: "<the right person>",
  region?, label?, order?}` or `{newPerson: NewPerson, region?, label?, order?}` (`{personId}` in the path is
  the person the box names now). Approved (or an administrator's), in ONE transaction: the path person's tag
  goes as a removal does (a portrait cut from the picture stays), and the right person takes the box with
  its region, words and place in the row, unless the request gives its own, and its place in
  `media.people`. Someone already tagged in the picture (listed without a box, say) is given the box.
  Turned down: the picture is as it was. An administrator may add `allowDuplicate: true`.
- Move and remove: as before. Withdraw any of them: `DELETE /api/media/{id}/tags/pending/{suggestionId}` or
  `POST /api/suggestions/{id}/withdraw` (as before; a withdrawal is not "turned down": no reason, no email).
- One request per person and picture: a member's request is refused with `409 already_pending` when any
  person it names (the person tagged, and for a replace also the person replaced) is named by another of
  their own waiting requests on the same picture, or, for someone new, when another of their waiting
  requests on that picture names someone new of the same name (case, accents and spacing do not count).
  Other members are not affected.
- What waits is filed under the person tagged (`suggestion.personId`); for someone new, under the person
  replaced, else the relative named, else nobody (`null`). The summary reads "Change the tag of A to B in a
  picture" or "Tag NAME (not in the tree yet) in a picture".
- A new person attached to a relative is research into that relative's branch: a member's request is
  refused `403 branch_closed` when that branch is closed (not for the member's own person).
- Errors: `400 invalid_tag` (a bad region, label or order; `personId` and `newPerson` both or neither; a
  replace naming the same person; a `newPerson` field out of bounds; `relation: "parent"` for a relative who
  already has two parents), `403 branch_closed`, `404 not_found` (picture, person, relative, or the person to
  replace is not tagged in the picture), `409 nothing_to_change`, `409 already_pending`, `409 namesake_exists`
  (administrator only, below), `429 too_many_pending`.

**What the administrator sees**: `GET /api/admin/suggestions?status=pending` lists each request once,
`kind: "tag"`, `proposed.tag = {op, mediaId, personId?, replacesId?, newPerson?, region?, label?, order?}`,
and for a waiting request that names someone new, `candidates` (as above). `GET /api/media/{id}` gives the
same in `pending` for the picture. Members never get `candidates`.

**The decision**: `POST /api/admin/suggestions/{id}/decision` → `200 {suggestion}`.
- `{decision: "approve"}`: applies it. For a request naming someone new this creates the person, then the
  tag; `suggestion.proposed.outcome = {personId, created: true, attached}` says who (`attached` false when
  the stated relation could not attach them: `other`, or `sibling` of someone with no parents on record).
- `{decision: "approve", person: NewPerson}`: the same, making the person as the administrator corrected the
  proposal (`400 invalid_decision` when a field is out of bounds).
- `{decision: "approve", existingPersonId}`: someone new is really someone already in the record: the tag
  is made for them and nobody is created (`outcome = {personId, created: false}`). `400 invalid_person` for
  someone not in the record, or for the person a replace takes the box from.
- `allowDuplicate: true` with either create form: make the person even though someone of exactly that name
  (folded, also among other names) is in the record. Without it: `409 namesake_exists` `{error, message,
  candidates}` and nothing changes; the request still waits.
- `{decision: "reject", note}`: turns any tag request down (add, move, remove, replace, someone new). `note`
  is the reason, REQUIRED for tag requests: 3–300 characters of plain text (`400 reason_required`
  otherwise). The same field name as every other "turn down" on the site (suggestions, identity requests,
  contributions, proposals: `note`), where it stays optional. The picture and the record are as they were.
  The reason is kept on the suggestion (`note`), shown to the member in `GET /api/suggestions` (status
  `rejected`, `note`) and in `declined` of `GET /api/media/{id}`, written to the audit trail
  (`change_log`: `action: "tag-request-declined"`, `table_name: "suggestion"`, `row_id` the suggestion,
  `reason` the note), and emailed to the member once (below; without the note when an assistant wrote it).
- `existingPersonId` or `person` on anything but the approval of a request naming someone new:
  `400 invalid_decision`. Other errors as before: `404 not_found`, `409 already_decided`, `409 conflict`
  (the tag can no longer be applied as asked, e.g. the person to replace is no longer tagged).

**A person made from a picture** is a real entry, made through the same path as an administrator's new
person and an approved `addPerson` (patch → records → rows, one transaction with the tag and the decision):
- grade (`status`) `probable`: a relative's word without a document. `confirmed` needs a record that states
  it, and the administrator's own add-person form starts at `probable`; `lead` would leave them out of the
  counts and never show them as an ancestor. Not marked living unless the proposal says `living: true` (the
  administrator's own form has an explicit "Living" box; a missing date of death proves nothing).
- `evidence` says they were named in a picture by a relative with no document yet, the stated relation and
  the member's note.
- attached through the usual link rules: `child` → their parent is the relative; `parent` → added to the
  relative's parents (the link graded `probable`, like the person, rather than the relative's grade);
  `spouse` → a partnership; `sibling` → the relative's parents become theirs; `other` or no relative →
  unattached. In the people index as soon as the tree reloads.
- the change log entry of every record written carries the suggestion's id and the reason "Named in a picture
  by <member name> (account <sub>); tag request <id>" ("Named in a picture by an administrator" for an
  administrator's own).

**The email** (core/notices.ts `tagDeclined`, a non-security sibling of the security notices: same layout,
same rules: sent after the decision is stored, never fails or delays the answer beyond the notice timeout,
logs `notice_sent` / `notice_failed` with `notice: "tag-request-declined"` and no address). Subject "Your
name suggestion for a photograph was not accepted · <site>"; the administrator's reason; a button "Open the
photograph" to `<site origin>/photos/<media id>`. It names nobody (not the people in the picture, not the
administrator). Only for a request turned down, never for an approval or a withdrawal.

## Journeys: travelling from one place to another

A journey is a record of its own: who went from where to where, when, how, by which stops, and what
documents, pictures, places to visit and chapters go with it. One journey can carry a whole family
or a ship's company; a person can have many. A journey without dates is a journey all the same: it
is listed, it is on the person's page among the undated things, and it is left out of everything
that is drawn against time. Places are towns at most, never street addresses.

### The written form (`JourneyRecord`)

The one form a journey is written in: an entry of the research's journeys file, a proposal, an
administrator's create or edit, and the `before`/`after` of the change log.

```
{ id, title, kind, from, to, depart, arrive, means, vessel, route, summary, grade, evidence, event,
  stops: [{place, date, note}], people: [{id, role, age, note, grade}],
  src: [source numbers], media: [picture ids], places_to_visit: [ids], stories: [slugs] }
```

- `kind`: `emigration` (to another country), `migration` (within a country, to settle), `relocation`
  (a move of home), `voyage` (a sea passage), `military` (a movement under orders), `return`, `other`.
- `from`, `to`, `stops[].place`: the place as written ("Bremerhaven, Germany"). On input either may be
  an object `{place, cc?, rg?, lat?, lon?}` giving the modern country and region and, when known,
  coordinates. At least one of `from` and `to` is needed. Places are shared `place` rows, found by
  normalised name; a new one takes its country and region from the object, else from the research's
  place resolver; a place gets coordinates only when the input gives them and it has none. A place row's
  name (here, in homes, everywhere a place is named) is the text without its notes in brackets and
  trailing remarks, with no space left before a comma ("Town (1900), State" is "Town, State") and initials
  at the end keeping their full stop ("Washington, D.C."); each import puts right a stored name read
  before this rule (`db/records.ts` `placeName`, `tidyPlaceName`; the build's copy in tools/build.ts).
- **Washington.** The state is written "Washington", with a town ("Spokane, Washington") and alone; the capital is
  always "Washington, D.C.". A part of a place that is exactly "Washington State", in any case, is understood
  wherever text comes in (the place field, research files, an assistant's arguments) and written "Washington"; the
  two spellings are one place row with one id. A place that is only "Washington" and is given with the codes of the
  capital (`US`, `DC`) is written "Washington, D.C.". A longer name ("Washington State Cemetery") and "Washington
  Territory" stay as they are. A search for "washington state" finds the state's places. The rule is one module for
  the pages, the API and the build: `services/api/src/core/washington.ts`. Text stored before the rule is put
  right once by `scripts/say-washington.ts` (the database) and `scripts/say-washington-files.ts` (a research workspace).
- `depart`, `arrive`, `stops[].date`: the dates as written; the year is read from them. `""` when not known.
- `means`: `ship`, `wagon`, `rail`, `road`, `air`, `foot`, `river`, `unknown` (`unknown` is a value of
  this list, the one given when nothing else is said). `vessel`: the ship's or train's name. `route`: the
  way taken, in words.
- `people[].role`: `traveller`, `head` (head of the party), `born-on-the-way`, `died-on-the-way`, `crew`.
  `age` as the document gives it. `grade` only when it differs from the journey's.
- "Nothing known" is no value. A `vessel`, `route` or traveller's `age` written `unknown`, `not known` or `?`
  (any case, with or without a remark in brackets, the rule of a place written so) is stored and served as
  `""`; a remark is kept: the vessel's and the route's at the end of the `evidence` ("Route unknown (by land,
  probably)."), an age's at the end of that traveller's `note` ("Age unknown (about forty)."). A text that
  says more ("unknown; overland, the family says") is kept as written. The static build (tools/build.ts)
  reads the research's journeys file the same way.
- `grade`: `confirmed`, `probable`, `lead`, `rejected`, `unknown`. `event`: the id of a shared-timeline
  event the journey was part of (a great migration), or `""`.
- On input common wordings are understood ("head of party", "military movement", "train", "steamship").

### The research's journeys file

`research/_supplements/journeys.json` (else `research/_journeys.json`), optional:
`{journeys: [JourneyRecord with an id], sources: [{key, title, url?, says?, quote?, kind?, checked?}]}`.
`src` may hold built source numbers, `"old:<number>"`, or keys of the file's own `sources`. A keyed
source is the built source with the same link (without a link: the same title) when there is one;
otherwise it is added to the record, numbered from 100,001 up, so that no later build can be given
its number (in the static build the ledger of "Source numbers" holds these numbers; the import numbers them in the
database, and knows them again by their link or title). (Every source made outside the build is numbered in that block: one an approved
suggestion adds and one an administrator adds as well. Numbers below it belong to the build.) People, pictures, places to visit and chapters the workspace does not have are left out
and counted in the import's notes. The import is idempotent (a hash for each journey); a changed
entry updates its journey in place; a journey the file no longer lists, and a journey made on the
site under an id the file uses, are left alone.

### Routes (signed in, identity settled)

`JourneyPlace` is `{name, cc, rg, lat?, lon?}` (`cc`/`rg` `""` when not known; coordinates only when
the place has them). `JourneyBrief` is `{id, title, kind, from: JourneyPlace|null, to:
JourneyPlace|null, via: [JourneyPlace], depart: {date, year}, arrive: {date, year}, means, vessel,
grade, people: [person ids], event}`.

- `GET /api/journeys?person=&kind=&yearFrom=&yearTo=&fromCountry=&fromRegion=&toCountry=&toRegion=` →
  `{total, journeys: [JourneyBrief]}`, dated ones in order of time (a journey is placed at the year it
  left, else the year it arrived), then the undated. A range of years takes every journey under way in
  it and none without a year. `400 bad_request` for a bad filter, `404 not_found` for an unknown person.
  - **A page at a time.** With any of `ids`, `family=1`, `q`, `limit`, `offset`, `leads`, `as`, `first`, `match` or
    `cast` (without them the answer is as above) → `{rev, as, total, offset, all, inFamily, everyone, decades: [[decade|null, count]], journeys:
    [JourneyBrief], cast: [PersonView]}`, in the same order and with its `ETag`.
    - `family=1`: those with a traveller in the family of `as`: that person, their direct ancestors through proven
      links, everyone descended from any of those, and the husbands and wives of them all. When none is theirs,
      everyone's are listed, as the page does, and `everyone` is `true` (as it is without `family`). `leads=1` says
      the reader has possible parents switched on.
    - `ids`: only these journeys (at most 200 ids, else `400 bad_request`): what the cards of one story name.
    - `q`: the words, together, must be in the title, the ship, a place or a traveller's name, accents aside.
      `match=words` (the story editor): each word somewhere in those or in the years.
    - `first=` (at most 200 ids): those most of these people travelled on come first. `cast=0`: nobody in `cast`.
    - `all` counts the journeys the other filters leave, `inFamily` how many of those are the family's, `total` what
      the list holds; `decades` counts the whole list by decade, in its order (`null`: no year).
    - `cast` is everyone who travelled on those sent. `limit` is 100 unless said, at most 200; a page may be
      shorter (about 850 kB with its people).
- `GET /api/journeys/{id}` → the journey in full: `{id, title, kind, from, to, depart, arrive, means,
  vessel, route, summary, grade, evidence, origin: "import"|"site", stops: [{place: JourneyPlace, date,
  year, note}], people: [{person: PersonBrief, role, age, note, grade}], event: HistoricalEvent|null,
  sources: [Source & {files: [{id, role, page, name, type, bytes}]}], pictures: [Media], visits:
  [VisitEntry], chapters: [{slug, title, kicker}], src, media, places_to_visit, stories}`. A file is
  fetched through `GET /api/sources/{n}/files/{fileId}`. `404 not_found`.
- `GET /api/journeys/arcs` → `{v: 1, step: 10, from, to, rows, undated, unplaced}`: every dated journey
  as a nameless arc by decade. A row is `[decade, fromCc, fromRg, fromLat, fromLon, toCc, toRg, toLat,
  toLon, journeys, people]`: coordinates are null unless the place has them (draw from the region's or
  the country's centre), `journeys` how many share the row, `people` how many travellers they carried.
  `undated` and `unplaced` count the journeys left out.
- `GET /api/times?year=` gains `journeys: [JourneyBrief & {state: "under-way"|"completed"}]`: the
  journeys under way that year (`completed` in the year one ends).
- `GET /api/people/{id}/life`: a journey is **one** entry of kind `journey` (not a departure and an
  arrival): `year`/`date` when it left (when it arrived, if only that is known), `endYear` when it
  arrived in a later year, `text` its title, `placeText` "from → to", `sources` its source numbers, and
  `journey: {id, title, kind, means, vessel, from, to, via, arrive, role, age, companions, grade}`
  (the person's own role and age; `companions` how many others travelled). Undated journeys are in
  `undated`.

### Administrators (`adminOnly`), all through the change log

- `GET /api/admin/journeys` → `{journeys: [JourneyRecord & {hidden, origin}]}` (hidden ones included);
  `GET /api/admin/journeys/{id}` → `{journey}`.
- `POST /api/admin/journeys` `{journey: JourneyRecord (id optional: made from the title), reason?}` →
  `{journey}`; `400 invalid_journey` (the message says what), `409 conflict` (the id is taken).
- `PATCH /api/admin/journeys/{id}` `{journey: {…only the fields that change; a list replaces the whole
  list}, reason?}` → `{journey}`.
- `POST /api/admin/journeys/{id}/merge` `{into, reason?}` → `{merged: {into, removed}}`: the kept
  journey takes what it lacked, travellers, sources, pictures, places to visit and chapters are joined,
  its own stops stay (the other's when it has none), then `{id}` goes.
- Hide, unhide and remove for good with the common routes: `POST /api/admin/hide|unhide|remove`
  `{kind: "journey", id, reason}`. Hidden: gone at once from every route above for members;
  `GET /api/admin/hidden` lists it under `journeys`. Removed: the journey and its links go (the people,
  sources, pictures and chapters stay); the change log keeps who, when and why, not the content.
- `GET /api/admin/changes?table=journey&row={id}` and `POST /api/admin/changes/{id}/undo` work for
  journeys (create, edit and import; not a merge).

### Proposals

`POST /api/suggestions` `{kind: "journey", summary, details?, sources, journey: JourneyRecord}`.
Sources are required as for every suggestion. The journey is checked against the record (`400
invalid_journey`): at least one traveller, at most 80, every person, picture, place to visit, chapter
and source number in the record, no street addresses. **Every traveller must be in research scope**
(`403 branch_closed`, naming the person). With `journey.id` naming an existing journey the proposal
changes it; without, it is a new journey. Approving (`POST /api/admin/suggestions/{id}/decision`
`{decision: "approve", journey?}`: the administrator's edited version when given) writes it;
`suggestion.proposed.journey.id` is then its id. MCP: `list_journeys`, `get_journey`,
`propose_journey`.

## Work, wars and battles, milestones, names and the other structured records

Beside a person's own record the database holds structured records of thirteen kinds (tables in
docs/database.md). Each kind has one **written form**: the form the research's structured file
gives, an administrator sends, a member or an agent proposes, and the change log keeps. Common
field names: `person` (a person id), `place` (a town as written, or `{place, cc?, rg?, lat?, lon?}`),
`from`, `to`, `date` (dates as written; the year, qualifier and second year are read from them),
`source` (a source number), `src` (source numbers), `organization` (the id or the name of one; a
name that is not on record makes an organisation), `grade` (confirmed, probable, lead, rejected,
unknown).

| `type` | Fields of the written form |
|---|---|
| `occupation` | `person`*, `title`*, `sector`, `organization`, `place`, `from`, `to`, `note`, `grade`, `src` |
| `milestone` | `person`*, `kind` (education, election, office, religious, legal, property, honour, census, membership, work, military, migration, residence, other), `title`*, `date`, `end`, `place`, `text`, `organization`, `outcome`, `detail` (an object; for an election `{office, party, opponent, votes}`; a sentence is kept as `{text}`), `grade`, `src` |
| `organization` | `name`*, `kind` (military-unit, employer, church, school, government, society, ship, other), `place`, `from_year`, `to_year`, `parent`, `note` |
| `repository` | `name`*, `kind` (archive, courthouse, library, website, society, private), `place`, `url` |
| `conflict` | `name`*, `kind` (war, campaign, rebellion, peacetime-service, unknown), `from_year`, `to_year`, `summary`, `source_url`, `event` |
| `side` | `conflict`*, `name`* |
| `battle` | `conflict`*, `name`*, `kind` (battle, siege, raid, march, prison, garrison, campaign, surrender, other), `place`, `date`, `to`, `summary`, `source_url`, `verified` |
| `service` | `person`*, `conflict`*, `side`, `organization` (the unit), `unit`, `rank`, `from`, `to`, `ended_as` (mustered-out, discharged, deserted, captured, died, changed-sides, unknown), `ended` (the record's words), `sequence`, `fate`, `ties`, `grade` |
| `service-battle` | `service`*, `battle`*, `presence` (present, probably-present, absent, unknown), `outcome` (unharmed, wounded, captured, killed, missing, died-of-disease, none-recorded), `note`, `grade` |
| `name` | `person`*, `kind` (birth, married, alias, spelling, nickname, title), `given`, `surname`, `full`*, `from_year`, `source` or `src` |
| `enslaved` | `name` and/or `description` (one is needed), `sex`, `age`, `est_birth_year`, `held_by`, `source` or `src`, `record` (which document), `date`, `place`, `valuation`, `disposition` (allotted, sold, bequeathed, given, hired-out, freed, listed, other), `disposition_text` (the record's own words), `received_by` or `received_by_name`, `note`, `linked_person` |
| `alternate` | `subject_table` (person by default), `subject`*, `field`*, `value`* (the rival value), `preferred`, `source` or `src`, `note`, `grade` |
| `association` | `person`*, `other` or `other_name` (one is needed), `kind` (guardian, godparent, witness, bondsman, executor, administrator, apprentice, master, neighbour, comrade, other: what the other was to the person), `date`, `source` or `src`, `note` |

\* required. A written form coming back out also carries `id` and, for each date field `x`,
`x_year`, `x_qualifier` and (for a range or a double date) `x_year_to`. **A man who changed sides is
two `service` records in order (`sequence` 1, 2), each with its own `side`.**

### Dates

Wherever a date is written, the text is kept and three things are read from it: the year (the first
in the text), a qualifier, and a second year. `"c. 1435"` → about; `"bef. 1790"`, `"by 1850"` → before;
`"aft. 1812"` → after; `"bp. 14 Feb 1699"` → baptism-for-birth; `"calc. 1823"` → calculated;
`"1849–50"`, `"bet. 1849 and 1855"` → between, with the second year; `"14 Feb 1736/7"` (a double date)
→ exact, year 1736, second year 1737. Life entries carry them as `qualifier` and `yearTo`.

### Source numbers

The database keys a source by its number, and everything written on the site that cites a source (life stories,
chapters, facts, journeys) stores that number. So a source's number is given once and is the source's for good.
The build (`tools/ledger.ts`) keeps them in **`research/_source-numbers.json`**, the ledger: it reads it when it
starts and writes it when something changed.

- **A source** is known by the research file that lists it and its key there, `<folder>/<name>:<key>` (the ids a
  chapter cites by); the first tree's by `_baseline/sources:<position>`; one that only the journeys file gives by
  `_supplements/journeys:<key>` (or `_journeys:<key>`). One source listed by several files (the same link and the
  same first 40 characters of the title) has one number, and each of those listings is recorded under it.
- **It keeps its number** when its title or its link is corrected, when entries are added, removed or moved
  around it, and when entries of its file are given other keys (they are then recognised by their link and title;
  one without a link by the same title and the same `says`).
- **A new source** takes the next number never used. Research numbers stay below 100,000; the sources made on the
  site, and the ones only the journeys file gives, are numbered above it.
- **A source that leaves the research** leaves its number empty. No other source ever gets it, and it has it
  again if it returns (under any key of the same file, or with the same link and title).
- **The first tree** is numbered by position, so its list is not reordered and does not grow once research
  sources are numbered after it: the build stops when it was. Add new sources to a research file; correct wording
  with `sourcePatch` in `_overrides.json`.
- **Do not give a key to another source.** A key whose link and title are both different from what they were gets
  a new number, with a line in the report (unless its `says`, thirty characters or more, is word for word the
  same). With only one of the two different it is taken for a correction of the same source: so put a new source
  under a new key, and never correct both the link and the title of a source in one build. A source without a
  link that has its title rewritten and its `says` changed at once is likewise taken for a new one. A renamed research file keeps the numbers of its sources with links; those without one are numbered anew.
- The merge report says when numbers are given, retired or come back (`source numbers: 3 new sources numbered
  2156 to 2158`; `source numbers: source 412 is no longer in the research; its number is kept free`).

The file is `{v: 1, highest, highestJourney, gone: [n], sources: {<identity>: {n, title, url, says?, before?}}}`,
one line to a source (`says` is a short hash; `before`: what the identity named under other numbers).

**Keep it with the research**: back it up, move it and put it under version control with the research files, and
commit nothing that drops entries from it. **Deleting it is not safe once the site has data**: a build without it
numbers the sources in the order it meets them, so research added in the middle of a file moves every later
number, and what was written on the site then cites other sources. The build stops, and writes nothing, when the
ledger is there and cannot be read.

- **A new workspace** (and `sample/`) needs nothing: the first build writes the ledger. (It is not written while
  a research file cannot be read, so that a half-written file is not numbered around.)
- **A workspace that is already on a site and has no ledger**: the first build numbers as every build before it
  did. Before importing it, check that its `site/data/sources.json` gives each number the title the site gives it,
  and that `highest` is not below the highest research number the site has (raise it by hand if it is).

### The research's files

- `db/seed/conflicts.json` (generic, in the repository): `{conflicts: [{id, name, kind, from_year,
  to_year, summary, source_url, event_id, sides: [{id, name}], battles: [{id, name, kind, place,
  country, region, latitude, longitude, from_date, to_date, from_year, to_year, summary, source_url,
  checked}]}]}`. Loaded by `scripts/db-seed.ts` (and by the migration script), before the import.
- `research/_supplements/structured.json` (the workspace; optional, every section optional):
  `organizations`, `occupations`, `milestones`, `service`, `enslaved`, `associations`,
  `alternate_facts`, `names`: lists of written forms (the file's own key names are understood:
  `person_id`, `other_person_id`, `held_by_person_id`, `to_person_id`, `name_as_written`, `alternate`,
  `record_date`, a `date` object `{date, year}`). `service` entries are keyed by `service_id`, the id
  of the entry in the research's list of service: they add the conflict, side, unit, how the service
  ended, its `order` and its `battles` to that record; a second entry under the same id is a second
  record (`<id>~2`). `conflict`, `side` and a battle are seed ids where they match and names where
  they do not: a name the seed does not have makes a conflict, side or battle of the family's own.
  Entries without a person in the tree are kept where the kind allows (`service` with `person_name`
  and `via_person_id`); what cannot be read is left out and counted in the import's notes. The import
  is idempotent, updates a changed entry in place, and removes an entry the file no longer has
  (records made on the site are never touched).

#### Citing sources in a chapter

A chapter (`stories/NN-slug.json`) cites the research's own sources, by the `key` each has in a
research file. Its `branch` says whose keys a bare id means.

```json
{ "slug": "the-mill-town", "branch": "rowan-thorne", "title": "The mill town", "body": [
  { "t": "p", "html": "Abel came home in 1945.[^R2]" },
  { "t": "q", "text": "We came by the early train.", "cite": "A letter[^_supplements:V1]" },
  { "t": "p", "html": "The family still has the shop ledger.", "src": ["R4", "linden-voss:L1"] }
] }
```

- **One sentence**: `[^id]` straight after it, in a block's `html`, `text`, `caption` or `cite` (and a
  dated line's `text`). One source to a mark; two sources are two marks, `[^R1][^R2]`.
- **A whole block**: `"src": [ids]` on a `p`, `q` or `fig` block (or a dated line): the block rests on
  these, and the marks are put after it. Not on `h` or `people` blocks, which show no sources.

| Id | Means |
|---|---|
| `R1` | that key in the chapter's branch: `findings.json`'s, else the one in `leads.json`, `kin.json` or a `passN.json` |
| `pass4:R1` | that file of the chapter's branch (`findings`, `leads`, `kin`, `pass4`, `pass5-dates`, …) |
| `linden-voss:L1` | another branch, looked up the same way; `linden-voss/pass4:L1` one file of it |
| `_family:F1` | `research/_family/findings.json` |
| `_supplements:V1` | a file of `research/_supplements/`; `_supplements/service-and-places:V1` one of them |
| `old:7`, `7` | source 7 of the first tree (`_baseline/sources.json`), or number 7 of the record ("Source numbers") |

`findings.json` goes first, so a later round that uses a key again takes no citation away from a
chapter already written; a source of that round then needs its file (`pass4:R1`). A key that two files
give to different sources, neither of them `findings.json`, is refused until the file is named. A key
made of digits only needs its file too (`findings:12`). The sources of `journeys.json` cannot be cited.
A source keeps its number ("Source numbers"); in a research file, cite it by its key all the same.

The build (`tools/cite.ts`) writes the record's numbers into `site/data/stories.json` (`[^n]`,
`src: [n]`) and keeps every cited source in `sources.json`, whether or not a profile cites it. A
citation that names no source is left out of the chapter, never failing the build, with a line in
`research/_merge-report.txt`: `stories/01-the-mill-town.json: [^R9] left out: unknown source`.
`\[^R1]` stays as written.

#### A chapter that moved

A chapter's `slug` is its address (`/stories/<slug>`), made from its title. When the title changes, change
the `slug` with it and list every slug the chapter had in `was`:

```json
{ "slug": "the-mill-street-years", "was": ["the-mill-town"], "title": "The Mill Street years", … }
```

Leave `was` in the file for good: it is what the read-only build follows, and what tells the import that this
is the same chapter. (Without it the old address is taken off the site and a new chapter made; adding `was`
later puts that right, unless the old one was changed on the site: then both stay, and the import says so.)
The file's own name may change or not. The build carries `was` into `site/data/stories.json` and follows it in
the `stories` of a journey. It leaves out, with a line in `research/_merge-report.txt`, what is not a slug, a
slug some chapter has now, and one that an earlier chapter names too.

### Routes (signed in, identity settled)

`DateOut` is `{text, year, qualifier, yearTo?}`. `PlaceOut` is `{id, name, country, region, latitude,
longitude}` (coordinates null unless the place has them).

- `GET /api/people/{id}/life` → as before, every entry now with `type`: `fact` (the person's own
  birth, death, burial), `event` (a line of the research's timeline), `home`, `self`, `picture`,
  `journey`, `occupation`, `service`, `milestone`; and `qualifier`, `yearTo` where the date has them.
  One list in date order (`entries`), the undated apart (`undated`).
  - `occupation`: `kind: "occupation"`, `year`/`endYear` from its first and last year, `text` the title,
    `occupation: {id, title, sector, organization: {id, name, kind}|null, place: PlaceOut|null,
    placeText, from: DateOut, to: DateOut, note, grade, sources}`.
  - `service`: `kind: "service"`, `year`/`endYear` from its dates (else the conflict's), `text`
    "conflict, side", `service: {id, conflict: {id, name, kind, from, to}|null, side: {id, name}|null,
    organization, unit, rank, from: DateOut, to: DateOut, endedAs, ended, sequence, fate, grade,
    sources, battles: [{id, name, kind, date: DateOut, place: PlaceOut|null, placeText, verified,
    presence, outcome, note, grade}]}`. A man's records come in their `sequence`.
  - `milestone`: `kind` the milestone's kind (`election`, `office`, …), `text` its title,
    `milestone: {id, title, outcome, detail, organization, end: DateOut, grade, text?}`.
- `GET /api/people/{id}` gains `names` (as the next route), `alternates: [{id, field, value,
  preferred, note, grade, src}]` (the rival values on record for the person's facts; the preferred
  value is the one in `person`) and `associations: [{id, kind, direction: "of"|"to", other:
  PersonBrief|null, otherName, date: DateOut, note, src}]` (`of`: the other was this person's
  guardian, witness…; `to`: this person was the other's). `person` may carry `prefix`, `suffix` and
  `buried.plot`.
- `GET /api/people/{id}/names` → `{person: {id, name, prefix, suffix}, names: [{id, kind, given,
  surname, full, fromYear, src, origin}]}`: birth names first, then the record's own "also known as",
  then those recorded beside it. All but titles are searched by `GET /api/search` and are in the
  index's search text (`q`); `person.aka` stays the record's own list.
- `GET /api/conflicts` → `{conflicts: [{id, name, kind, from, to, summary, url, event, origin, sides:
  [{id, name, served}], people, records, battles}]}`, earliest first. `origin`: `seed` (generic),
  `import` or `site` (the family's own). `people`/`served` count family members with a service record.
- `GET /api/conflicts/{id}` → the same with `battles: [{id, name, kind, date: DateOut, to: DateOut,
  place: PlaceOut|null, placeText, summary, url, verified, origin, family}]` (`family`: how many of
  the family were, or may have been, there) and `served: [service as in the life view, with person:
  PersonBrief|null, via: PersonBrief|null, name]`. `404 not_found`.
- `GET /api/battles/{id}` → `{id, name, kind, date, to, place, placeText, summary, url, verified,
  origin, conflict, people: [{person, via, name, service, side, unit, rank, presence, outcome, note,
  grade}]}`. Ids of the family's own conflicts, sides and battles contain a colon: URL-encode them.
- `GET /api/enslaved?q=&place=&holder=&limit=&offset=` → `{total, records: [EnslavedRecord]}`, by the
  year of the record. `q`: every word must be in the name as written or the description (case and
  accents ignored); `place`: words of the place; `holder`: a person id. `EnslavedRecord`: `{id, name,
  description, sex, age, estBirthYear, heldBy: PersonBrief|null, record, date: DateOut, place,
  placeText, valuation, disposition, dispositionText, receivedBy: PersonBrief|null, receivedByName,
  note, linkedPerson: PersonBrief|null, src}`. `GET /api/enslaved/{id}` → one, with `alsoIn`: other
  records that write the same name. A holder an administrator has hidden is not named; the record stays.

### Administrators and proposals

- `GET /api/admin/facts/{type}?person=&limit=&offset=` → `{total, facts: [written form]}`;
  `GET /api/admin/facts/{type}/{id}` → `{fact}`; `POST /api/admin/facts/{type}` `{fact, reason?}` →
  `{fact}`; `PATCH /api/admin/facts/{type}/{id}` `{fact: {…the fields that change; "" clears one},
  reason?}` → `{fact}`; `POST /api/admin/facts/{type}/{id}/delete` `{reason?}` → `{deleted}`. The id
  of a `service-battle` is `<service id>~<battle id>`. `400 invalid_fact` (the message says what),
  `404 not_found`, `409 conflict` (it points at something that is not there, or the id is taken).
  Every write is one change-log entry (`table` the record's table, `before`/`after` the written form)
  and can be taken back with `POST /api/admin/changes/{id}/undo`, a deletion included.
- A proposal: `POST /api/suggestions` `{kind: "fact", summary, details?, sources, fact: {type, …}}`
  with `type` one of occupation, milestone, service, service-battle, name, enslaved, alternate,
  association. Sources are required; the record is checked (`400 invalid_fact`); everyone it names
  must be in research scope (`403 branch_closed`), except the member's own person. Approving writes it (the administrator's edited
  `fact` when the decision carries one). With `fact.id` the proposal changes the record of that id, which has to be
  there (`404 unknown_record`) and about the same person (`400 invalid_fact`); the people of the record as it is
  are asked about too, and a closed branch is the answer before any of this (without saying whose the record is). A battle on a service record is about the person of that record. The same goes for
  `journey.id`: everyone on the journey now is asked about, and at least one of them stays on it. Whoever decides
  sees the one there as it is now (`replaces` in `GET /api/admin/suggestions`, `before` in a review set; kept as
  `proposed.replaced` once approved). An assistant never keeps such a proposal (`needs_person`). MCP: the
  `records` of `update_person`.
- The scans of an approved record. When the proposal sent exactly **one** source, its attachments are
  filed under that source (the source the record now cites: the one with the same link, else the one the
  approval made) as `POST /api/admin/sources/{n}/files` files one: the clean copy (a picture without its
  metadata), the next pages of scans in the order attached, one change-log entry each, `added_by` the
  deciding administrator. This happens right after the approval, not in its transaction: the clean copy
  exists only once the approval is through, and a file that cannot be filed (no archive, a copy that
  failed) leaves the decision standing and the attachment for an administrator to file by hand (logged
  `suggestion_scan_not_filed`). With several sources sent it is not guessed which one the scans belong
  to: they are left for the administrator (logged `suggestion_scans_left_for_admin`). A rejection files
  nothing. Journeys, chapters and other kinds are unchanged: their attachments are filed by hand.

## What the pages asked for (supersedes earlier wording anywhere in this spec)

Found while the member and admin pages were built against the routes. The changes to routes described
earlier are written in where those routes are described; the rest is here.

- **Registration** answers one `400 invite_invalid`, with one message, for an invite that is wrong, expired,
  used or revoked, and for a person who has an account by now: nothing tells a caller whether a code exists.
- **The short name of the site.** `GET /api/meta` has `shortName` when the built data gives one, else the
  deployment's (`siteShortName` in `infra/config.json`, optional, at most 40 characters; the API reads it as
  `SITE_SHORT_NAME`). The generated `js/config.js` is `window.FH = {mode, title, shortName?, geo}`, so the
  header reads the same before and after sign-in. The local server takes both from the workspace's `meta.json`.
- **An unlinked administrator** may `GET /api/story/pictures/{id}/file` (to review what members sent); every
  other family route still answers `403 unlinked` until they are linked.
- **A member's own story.** `StoryEvent` and `StoryPicture` have `status`: `pending`, `approved` or `declined`,
  what became of the contribution the entry was sent with (`review` is unchanged: who can see it). Changing an
  entry that was declined (`PATCH /api/me/story/events/{id}` or `…/pictures/{id}`) sends it again: it joins the
  contribution that is waiting (a new one, with a new notice, when none is) under a new id, and reads `pending`.
- **Suggestions.** `POST /api/suggestions/{id}/withdraw` (the sender only, while it is pending) → `{suggestion}`,
  closed as `rejected` with the note "Withdrawn by its sender."; `404 not_found` for anyone else's,
  `409 already_decided`. `DELETE /api/media/{id}/tags/pending/{suggestionId}` → `{ok: true}` does the same for a
  picture tag that is waiting. To revise something sent: withdraw it and send it again. A journey or a record
  a member proposes about **themselves** needs nobody's consent (their own person is not checked against the
  open branches; anyone else named still is: `403 branch_closed`).
- **Sources on approval.** Approving a suggestion of kind `journey` or `fact` writes its `sources` into the
  record and cites them: a source whose link is already a source of the record is that source; any other
  becomes a new one (numbered from 100,001, `from: "suggestion"`, `checked: "suggested"`, its `citation` as
  `says`), in the same change as the journey or record. A journey and the kinds that cite through citations
  (work, milestones, service) get them as citations after the numbers the proposal named in `src`; the kinds
  with one source and a list of further ones (names, rival values, ties, records of the enslaved) get the first
  as their source when they have none, the rest as further sources.
- **One source.** `GET /api/sources/{n}` → `{source, citedBy: [{id, name}], citedCount, files: [{id, role, page,
  name, type, bytes}], links: [{childId, parentId}], partnerships: [{id, a, b}], journeys: [ids], occupations:
  [{id, personId, title}], service: [{id, personId}], names, alternates, associations, enslaved}` (the last four
  are counts, of what a page would show). `source` is the source as in the list plus `heldBy`, `reference`, `access`, `readAs`, `readOn`
  and `repository: {id, name, kind, url} | null`. `404 not_found`. Sources in every answer now carry `heldBy`
  and `reference` when an administrator has recorded them.
- **Links.** `GET /api/people/{id}/links` partners have `written`: the marriage as the record words it (date and
  place together). `startDate` is the date that wording begins with, when the part before its first comma,
  bracket or semicolon holds a year ("13 May 1955, Some County" gives `"13 May 1955"`; the year is the
  partnership's `startYear`), else `""`; once an administrator has entered a start date, start place, end
  date or end reason, the import leaves all of them as entered and the wording no longer moves the date.
  `startPlace` is filled only when an administrator has entered it (the import never splits the place out of
  the wording). The page shows `written`, and the entered date and place in its stead once a place is entered.
- **A life.** `GET /api/people/{id}/life`: the record's own birth or death and the research's line for the
  same event in the same year are **one** entry (`type: "fact"`, the record's date and place, the research's
  words and sources); nothing else is folded together. A journey entry has `companionIds` beside `companions`.
  The answer has `sources: {"<n>": {n, title, url?, kind?}}` for every source its entries cite (journeys, work,
  service and milestones included).
- **Rival values.** In `alternates` of `GET /api/people/{id}`, an empty `preferred` is filled from the record
  for the fields the record has (`birth_date`, `birth_place`, `death_date`, `death_place`, `burial_place`,
  `name`). The record keeps no source per field, so the kept value comes without one.
- **Battles** are in date order (year, then the day and month of the date as written), the undated last, in a
  service record and in `GET /api/conflicts/{id}`.
- **`GET /api/enslaved?person=<id>`** finds the records tied to that person in any way: who held, who received,
  or the individual themselves (`404` for someone not in the record). `q`, `place` and `holder` as before.
- **Pictures.** `Media` has `place` (a town) when somebody has said where it was taken.
  `GET /api/media/tags` → `{tags: {"<mediaId>": [{personId, region, label, order}]}}`: every tag that says more
  than "is in it", at once (the site reads them with the pictures, `GET /api/pictures`). `DELETE /api/media/{id}/tags/{personId}?reason=` keeps the reason with the change.
- **Where people were living.** `GET /api/places/homes` → `{homes: {"<personId>": [{year, endYear, place, cc, rg,
  lat, lon, basis}]}}`: every dated place of living of everyone in the record, at town level, in year order. (No page
  asks for it any more: `GET /api/family/places` has the numbers of a family, and this answers for one more release.) `basis` is `home` (a home on record that
  carries a year: the research's, or the member's own once approved) or `census` (a census milestone that
  counted them there; `endYear` is null, and a census graded `rejected` is left out). Two of one person in one
  year are in the order the record writes them (a home's place in the `lived` text, a census's in the
  milestones), a home before a census at the same place in that order, and then by row id: the same answer
  every time (site/data/homes.json of the static build is ordered alike). `/api/times` reads the
  same list (a census counts as a home there: `basis: "home"`, `since` its year).
- **Journeys from the research file.** A `from`, `to` or stop written "unknown" (with or without a remark in
  brackets) is no place: nothing is made for it, the end is `null`, a stop is left out, and a remark is kept
  at the end of `evidence` ("From unknown (…)."). `depart` and `arrive` given as `{date, year}` are placed at
  that `year` (`null`: not placed, whatever the text says); given as text, the year is read from it. The same
  holds for what an administrator or a member sends. The local server resolves places as the import script does.
- **Years.** A year whose last digit is unknown ("162?") is not read as the year 162: it gives no year, and the
  next year written in the same date is read instead ("162? (baptised 1624)" is 1624).
- **Scans on the local server.** `POST /api/admin/sources/{n}/files` works there: the scan is copied into a
  folder of the server's own (beside its uploads), never into the workspace's archive.

Not done, and why: repeated facts (five census lines for one household) are not marked as the same fact,
because which lines are one fact is a judgement of the research, not something to infer from their wording;
a picture tag has no `kind`, because nothing in the record says what the kinds would be (its `label` holds the
words); a member deleting their own entry gives no reason (an administrator's removal does, through
`POST /api/admin/remove`).

## Edit profile: changing a page from the page (phase 1: your own page)

A member changes the fields of their own page from the page itself; an administrator changes anyone's.
Server: `core/profile-changes.ts` (shapes, checks, `planProfileChange`, `planSources`, the service),
`routes/profile.ts`, `db/life-writer.ts`, `db/site-fields.ts`. Migration `008_profile_edits.sql`
(docs/database.md). Later phases (other people's pages with the subject's approval, died and buried,
moves, scans and pictures as sources, connections, the inbox, emails, the MCP tool) keep these shapes.

### By hand, and through an assistant (owner, 28 Dec 2026; supersedes earlier wording anywhere in this spec)

"If people manually put in updates, there's no admin approval required. Only agent changes require it unless the user allows it to
make those changes." "Removing people is the only thing. Adding pictures to someone who has an account is the only thing that should require
approval." Server: `core/hand.ts` (the rule), `core/profile-changes.ts`, `core/suggestions.ts`, `core/tags.ts`, `core/story.ts`,
`core/story-pictures.ts`; tests: `test/hand.test.ts` (a table with a row for every kind of change and every route a member writes to).
No migration.

| Change | Confirmed member, by hand | Self-confirmed member, by hand | Assistant without the right | Assistant with it | Administrator, by hand |
|---|---|---|---|---|---|
| Facts, names, homes, events, work, military service, life story, of any page | at once | own page, at once; else `403 link_unconfirmed` | waits | as its member's hand | at once |
| Family links, a new person in the tree | at once | `403` | waits | as its member's hand | at once |
| Journeys, battles, what is said of a picture, taking a picture away | at once | `403` (a picture of My story is their own) | waits | as its member's hand | at once |
| A story or a chapter, a structured record | at once | `403` | waits | as its member's hand | at once |
| A picture, a portrait, or a name on a picture, for somebody **without** an account, or oneself | at once | own page, at once | waits | as its member's hand | at once |
| The same for somebody **with** an account | waits for them or an administrator | `403` | waits | waits for them or an administrator | at once |
| That somebody has died | at once; with an account: `403 ask_administrator` | `403` | waits | as its member's hand | at once |
| A search that found nothing ("Searched before") | at once | own page, at once; else `403` | at once | at once | at once |
| Removing a person from the tree | not offered | not offered | not offered | not offered | at once |

- **At once** means: applied in the request, shown to everyone, `200 {applied: true}`, stored as a suggestion of the member's own
  (`decided_role = 'self'` on one's own page, `'member'` on another), and in the change log. `can.outcome` and every `onChange` read
  `at-once`. The rules of "New information and critical pieces" and "Changes to someone else's page" below decide what waits for whom only for an
  assistant without the right, and under `memberChanges: "approve-first"`. What was waiting when the rule changed waits on, and is decided as ever.
- **A picture of somebody with an account** is asked about for each of them (`waitingOn`): they see it, or its place in a picture, under
  "Changes to my page", and answer `POST /api/me/approvals/{id}`; an administrator may as well. Of an account no administrator has confirmed, an administrator
  answers. A picture that shows on somebody else's page shows there at once, and only the names of account holders wait.
- **What never applies at once, nor says why to a member:** a family link that would run into one an administrator has hidden. It is sent to
  the administrators as before, whichever link near it is hidden, so that the answer tells nobody that something is.
- **The limits of a day stay** ("How much one member can do in a day").
- **The change log** marks each such entry: `detail.member: true` (made by a member), `detail.assistant` (the name of the connection or token it
  came through). `GET /api/admin/changes?members=1` lists only those (`member`, `assistant?`); the page marks as "New" what is later than `seen`. Each administrator has a place in it
  (`LOGSEEN#<sub>`): `GET /api/admin/changes/new` → `{count, seen}` (changes by members since; at most 99, at most 30 days back for one who never looked),
  `POST /api/admin/changes/seen` `{upTo}` moves it forward. The number is shown with those of what waits. All of it can be undone there, life
  lines, names on pictures and pictures included (`core/undo.ts`); a story's text is put back in the editor. Nothing is emailed.

### Who may change what (phase 1; for an assistant without the right, and under `approve-first`)

| Caller | Page | What happens |
|---|---|---|
| Member, link confirmed by an administrator, on the site | their own | new information applies at once (`200`, `decided_role = 'self'`); a change to a critical piece waits for an administrator (`202`), see "New information and critical pieces" |
| Member, link only self-confirmed | their own | waits for an administrator (`202`); the administrator approves it with `POST /api/admin/suggestions/{id}/decision` and it is applied then, through the same planner |
| Member, link confirmed | anyone else | waits for that person, a parent, or an administrator: see "Changes to someone else's page" |
| Administrator (cookie session) | anyone, closed branch included | applies at once, `decided_role = 'admin'` (own page: `self`) |

### New information and critical pieces (where a change does not apply at once by hand; owner, 25 Dec 2026: "for new information yes, for editing existing requires admin on critical pieces")

On a member's own page (one function: `changeNeedsAdmin` in `core/profile-changes.ts`):
- **Critical fields:** display name, middle names and surname at birth, sex, born (the date and the place each on its own),
  died, buried, living. Setting one that is empty (sex `U` counts as empty) is new information and applies
  at once; changing or emptying one that has a value waits for an administrator.
- **Critical lines:** a name, home, life event or work that the research wrote, or that rests on a
  document (any cited source that is not a family statement): changing or removing it waits. The research's
  timeline lines are still not editable.
- **Not critical** (apply at once even when changed or removed): About, the choice of portrait, and names,
  homes, events and work the member added on the site on their own word. Adding anything new applies at once.
- An administrator's own change applies at once; a member whose link is only self-confirmed waits for
  everything. A waiting change is a pending `profile` suggestion in the administrators' queue
  (`GET /api/admin/suggestions`); `POST /api/admin/suggestions/{id}/decision` with `approve` applies it
  through the same planner (send `acceptCurrent: true` to apply it although the page has changed since: the
  `was` check otherwise answers `409 changed_since` with `now`), with `reject` and a `note` turns it down
  (the member reads the note in My suggestions). The sender takes it back with `POST /api/suggestions/{id}/withdraw`.
- **Applying an approved change to what the research wrote:** a research home (one of `lived`) leaves the
  record's `lived` (marked, so the import keeps it out) and, for an edit, the edited home is added as the
  member's own line; a research milestone or work is changed in place and becomes the site's
  (`import_hash` cleared, so the structured import leaves it alone), or for a removal is hidden (that import
  would bring a deleted one back); a record name ("also known as") leaves the record's `aka` (marked).
  A name from the research's structured files (`origin = 'import'`) is not offered for removal.

Other owner's decisions recorded for later phases (they do not change phase 1): uploaded images and
scans always wait for an administrator before the family can open them, on any page (phase 2, with scans
as sources); the site saves a copy of a cited web link where it can, safely, after the change is applied
(done: "Pages cited on the site", under "Saved copies"); in a closed branch, changes from others are
allowed for the subject's (or an administrator's) approval rather than refused, and a recorded parent with a
confirmed account may approve changes to their child's page when the child has no account (both phase 2).

Nothing sent through an assistant applies at once, unless its member lets it make changes, or an administrator lets it act as one
("Change sets, and what an assistant may do"). A change about yourself needs no research consent; an
administrator is not held to consent.

### `GET /api/people/{id}/profile` → `ProfileEdit`

`404 not_found` for a person not in the record (or hidden). Any signed-in, settled caller may read it;
`can.edit` says whether they may change it.

```ts
interface ProfileEdit {
  person: PersonBrief;                 // {id, name, years, sex?, living?, photo?}
  mine: boolean;                       // the caller's own page
  can: { edit: boolean; why?: 'not_own_page' | 'link_unconfirmed'; outcome: 'at-once' | 'admin' };
  header: {
    name: Field<string>; birthSurname: Field<string | null>; sex: Field<'M' | 'F' | 'U'>;
    given, middle, surname, suffix, nickname, birthMiddle: Field<string | null> & { reading: 'set' | 'derived' };  // "Names in parts"
    nameAtBirth: string | null;
    names: { id: string; kind: string; full: string; fromYear: number | null; sources: number[]; origin: string; editable: boolean; onChange: 'at-once' | 'admin' }[];
    portrait: string | null;           // as Person.photo ("p/<file>.jpg")
    pictures: { mediaId: string; caption: string; photo: string | null; chosen: boolean; canBePortrait: boolean }[];
  };
  about: Field<string | null> & { by: PersonBrief | null; own: boolean };   // own: written by the person themselves
  born: Field<{ d?: string; p?: string; cc?: string; rg?: string }>;
  died: Field<{ d?: string; p?: string }>;   // editable: false in phase 1
  buried: Field<{ p?: string; u?: string }>; // editable: false in phase 1
  life: LifeItem[];
  sources: Record<string, { n: number; title: string; kind?: string; url?: string; checked?: string }>; // every number cited above
  pending: ChangeView[];               // waiting changes to this page: the caller's own (an administrator: all)
}
interface Field<T> { value: T; sources: number[]; hidden?: true; setOnSite?: string; editable: boolean;
  onChange: 'at-once' | 'admin';                    // what saving a change to (or emptying) this field will do, for this caller
  parts?: { d: 'at-once' | 'admin'; p: 'at-once' | 'admin' } }   // born only: the date and the place on their own
interface LifeItem {
  id: string; type: 'home' | 'event' | 'work'; kind: string; title: string;
  date: string; end: string; fromYear: number | null; toYear: number | null;
  place: string; text: string; organization: string; sources: number[];
  origin: 'research' | 'self' | 'site'; editable: boolean; pending?: true;
  onChange?: 'at-once' | 'admin';    // what saving a change to (or removing) this line will do, for this caller
}
```

- `Field.sources`: citations of that field (`citation.field`); `setOnSite`: when it was last changed on
  the site (the import keeps it); `hidden`: an administrator hid it (`value` null, not editable).
- `onChange` (on every field, name and line; `parts` on born): `admin` when the caller's change would wait
  for an administrator ("An administrator checks changes to this"), `at-once` otherwise. Setting an empty
  field is always at once for a confirmed member (born: see `parts`). `can.outcome` stays the page-level
  summary (`admin` only for a self-confirmed member or a page the caller cannot change).
- `names`: rows of `fh.person_name`; editable are those added on the site and the record's own (`origin`
  `record`, removed after an administrator's check). Titles and names from the structured files are not.
- `life`: homes (`type: 'home'`: the research's `lived` homes, and rows of origin `self`/`site`), life
  events (`event`: the research's timeline lines and milestones, legacy "My story" lines, and milestones
  made on the site) and work (`work`: occupations). Everything but the research's timeline lines is
  `editable` (with `onChange` saying whether it waits); timeline lines are greyed with "Tell us this is
  wrong" (Suggest a change). `pending`: a "My story" line still
  waiting, shown to its author and administrators.
- Lines the administrator hid of the research (`lived`, `timeline`) are left out.

### `POST /api/people/{id}/profile/changes` with a `ProfileChange`

```ts
interface ProfileChange { op: ProfileOp; sources?: SourceRef[] /* ≤ 20 */; note?: string /* ≤ 600 */;
  pictures?: NewPicture[] /* new pictures of fields.narrative: "Life story in one document" */ }
type SourceRef =                                    // ref: what fields.narrative marks it by, [^ref]
  | { kind: 'link'; url: string; title: string; citation?: string; quote?: string; ref?: string }
  | { kind: 'citation'; title: string; citation: string; quote?: string; sourceKind?: string; ref?: string }
  | { kind: 'existing'; n: number; note?: string }
  | { kind: 'self'; note?: string };                // "I know this myself"; note: how you know (≤ 600)
type ProfileOp =
  | { op: 'fields'; fields: { name?: string; sex?: 'M' | 'F' | 'U'; birthSurname?: string | null; about?: string | null;
        born?: { d?: string | null; p?: string | null; cc?: string; rg?: string } };
      was: Record<string, unknown> }                // for each key of fields: the value the page showed
  | { op: 'name-add'; name: { kind: 'birth' | 'married' | 'alias' | 'spelling' | 'nickname'; full: string; fromYear?: number } }
  | { op: 'name-remove'; id: string; reason: string }
  | { op: 'life-add'; item: LifeItemIn }
  | { op: 'life-edit'; id: string; item: LifeItemIn; was?: Partial<LifeItem> }
  | { op: 'life-remove'; id: string; reason: string }
  | { op: 'portrait'; mediaId: string };
interface LifeItemIn {
  type: 'home' | 'event' | 'work';
  kind?: string;            // event: education, election, office, religious, legal, property, honour, membership, work, military, migration, other
  title?: string;           // event, work: required (≤ 200)
  date?: string; end?: string;                 // as written (≤ 80); work: from and to
  fromYear?: number; toYear?: number;          // home: the stay (1000 to this year; toYear ≥ fromYear)
  place?: string | { name: string; cc?: string; rg?: string };  // a town (≤ 160); home: required
  text?: string;            // ≤ 600
  organization?: string;    // event, work (≤ 200): an organisation by name, made when new
}
```

Answers: `200 {applied: true, change: ChangeView, profile: ProfileEdit, waiting?: ChangeView[]}` (it shows
already; `profile` is the page as it is now) or `202 {applied: false, change: ChangeView}` (all of it waits
for an administrator). **A `fields` save that holds both new information and a critical change is split
by the server**, field by field (the date and the place of birth apart): the new part applies and is
`change`; the critical part is stored as a second, waiting change, returned in `waiting` (one entry) and
listed in `profile.pending`. Each part keeps the change's sources, note and `was`. Every other op is wholly
at once or wholly waiting.

```ts
interface ChangeView {
  id: string; summary: string; op: ProfileOp; sources: SourceRef[]; created: string;
  by: { name: string; mine: boolean };
  state: 'waiting' | 'applied' | 'declined' | 'withdrawn';
  waitingOn: PersonBrief[];          // always [] in phase 1
  note?: string; decidedRole?: string; decidedAt?: string; canWithdraw: boolean;
}
```

A waiting change is withdrawn with the existing `POST /api/suggestions/{id}/withdraw`.

**Rules.**
- One change is one section saved. Text is plain (no `<` `>`). About: at most 1,200 characters, may be
  emptied (`null`). `died`, `buried`, `living` and the research's texts: see "Every fact of a page, editable where it stands".
- **`was`.** `fields` must carry, for each key it changes, the value the page showed (`born` compared on
  `d` and `p`). Where the page now holds something else: `409 changed_since` with `now: {<key>: <value>}`;
  the editor shows the section again with the current value. A key the page already holds as asked is
  skipped; if nothing is left the change is stored as applied and changes nothing. `life-edit` may carry
  `was` (the line as shown: `type, kind, title, date, end, fromYear, toYear, place, text, organization`);
  any key that differs gives `409 changed_since` with `now` (the line now). `was` is held to a size (60,000
  characters for one text, 120,000 in all) before anything of it is read: `400 invalid_change`.
- **Sources.** Required (`400 source_required`) for: a change of date or place of birth; a birth surname
  or middle names at birth set; a name of kind birth, married or alias; a home; a life event or work with a date. Invited for the
  display name, sex, a nickname or spelling, the portrait; none for About. "I know this myself" counts.
  An administrator may apply without one. `upload` and `picture` kinds: `400 invalid_source` (phase 2).
- **What a source becomes.** A link: the source with that URL if there is one, else a new source. A
  written citation: a new source (`says` = the citation, `kind` = `sourceKind` or `other`). An existing
  source: cited by number. "I know this myself": the author's family statement of the day — kind
  `family-statement`, `checked: 'statement'`, `access: 'private'`, titled "Family statement by Bea Alder,
  1 June 2026", made once per author per day; the citation's `note` holds what was stated and the "how
  you know" words. New sources are numbered above 100,000.
- **Where sources are cited.** On `born`, `name` (also for its parts and the name at birth) and `sex` as field citations
  (`citation.field`; the citations of a value go with it when it is replaced, and stay where something else they may be
  cited for stays: the place beside a new date, the name beside a new nickname); on a home as event citations; on a name,
  milestone or work as that record's sources.
- **Grade.** Everything a page writes is graded `probable` at most (a family statement never makes
  anything `confirmed`); an administrator confirms in their editors. The person's own `grade` is never
  changed by a profile edit.
- **A value replaced on the person's word alone** (only family statements as sources) on name, date or
  place of birth: the earlier value is kept as a rival (`alternate_fact`, origin `site`, note "The record
  said this until … changed it on …"), served in `alternates` of `GET /api/people/{id}`.
- **Places** go through `looksLikeStreetAddress`: `400 street_address`. A birthplace may carry `cc`/`rg`
  from the place control (`validatePatch` takes them on `born`); they are stored as the birth country and
  region, and a new place row gets them.
- **Rate limits.** 100 at-once changes a day to one's own page (`429 too_many_changes`), each change of a set counted; at most 10 sources a change (20 for a life story, or shared by a set); the existing 50 waiting
  suggestions per member (`429 too_many_pending`); one waiting change per sender and part of the page
  (`409 already_pending`).
- **Storage and the change log.** Each change is a suggestion of kind `profile`. One that applies at once
  is stored `approved` in the same transaction that applies it; every change-log entry it writes carries
  its id. The person record goes through `planPeople` (marks in `site_fields`), About and the birth
  surname as one entry of table `person-profile` (undoable from the change log), names, milestones and
  work through `planFact`, homes through `planLifeEvent` (table `event`), the portrait as table
  `media_person` action `portrait`. My suggestions (`GET /api/suggestions`) leaves out changes their
  sender applied at once.
- **Administrators** hear of members' own changes on their notices page: one `admin-notice` of type
  `profile-applied` (`{accountId, personId}`) per member per day. Nothing is emailed.

**Errors.** `400 invalid_change`, `source_required`, `invalid_source`, `street_address`, `reason_required`
(3 to 300 characters for a member's `name-remove`, `life-remove`, `paragraph-remove` and `connection-remove`; optional for an administrator); `403 not_own_page`, `identity_required`;
`404 unknown_person`, `not_found` (a line or name that is not the page's or cannot be changed here);
`409 changed_since` (with `now`), `already_pending`; `429 too_many_changes`, `too_many_pending`.

### Changes to someone else's page (phase 2, part A)

By hand these apply at once ("By hand, and through an assistant"); what follows holds for what waits.

Owner's rules (25 Dec 2026): a change about someone else needs "either their approval or an admin's
approval"; a child's page: a parent may approve "if they don't have an account", otherwise "the account
owner or admin must approve"; a closed branch "can still be allowed for approval"; rule 1 holds for the
result. Server: `core/profile-approvals.ts` (`whoApproves`), `core/profile-changes.ts`. No migration
(the columns of 008 carry it: `approvals`, `decided_role`).

**Who may propose.** A member whose link an administrator confirmed (`403 link_unconfirmed` otherwise),
to anyone's page, closed branch included (it is sent for approval, not refused; research and assistant
tools stay refused in closed branches). The same ops as on one's own page, except: `fields.about`
(`400 invalid_change`: About is only ever the person's own) and `portrait` (`400 invalid_change`: the
person or an administrator). A source is required for everything but `name-remove` and `life-remove`
(which need a reason) — `400 source_required`; "I know this myself" is accepted and the change is marked
`unverified`. Limits: 100 changes a day to other people's pages (`429 too_many_changes`), 5 waiting from one
member about one person (`429 too_many_pending`), the existing 50 waiting per member, and one waiting
change per part of a page (`409 already_pending`).

**Who agrees** (`whoApproves`, besides an administrator, who always can and whose decision settles it):

| The person | Who agrees (`needs`) |
|---|---|
| has died | administrators only (`admin`) |
| has an account that is active, linked by an administrator and settled | that person (`subject`) — a child with an account too |
| has an account that is disabled, waiting or self-confirmed | administrators only |
| is a child (`person.is_minor`, the mark that also keeps a child from holding an account) with no account | each recorded parent (birth or adoptive link, not rejected, not only possible) with such an account (`parent`); with none, administrators only |
| anyone else without an account | administrators only |

Nobody answers their own proposal, except a parent proposing for their own account-less child: that
counts as the parent's agreement at once.

**Rule 1 for the result.** A `fields` change is split by field as on one's own page; every other op is
one piece. A piece that is new information applies on the agreement alone (`decided_role` `subject` or
`parent`; a parent's own change to their account-less child's page applies at once, `200`). A piece that
changes a critical fact that has a value (`critical`) is recorded as agreed (`approvals[].by/at`) and
waits for an administrator as well (`needs: 'admin'`); both people see that.

**Answers.** `POST /api/people/{id}/profile/changes` → `202 {applied: false, change, waiting?}` (a second
piece in `waiting` when the change was split), or `200 {applied: true, change, profile, waiting?}` when a
parent's piece applied at once. `GET /api/people/{id}/profile` for someone else's page: `can = {edit,
outcome, approval: {needs, by: PersonBrief[]}}` (`outcome: 'at-once'` only for a parent of an account-less
child), every `onChange` is `admin` (for such a parent: rule 1's flags), `about.editable` is false.
`pending` lists the waiting changes to the page the caller may see: their own, and all of them for the
person it is about, a parent who answers for them, and administrators.

`ChangeView` gains `needs?: 'subject' | 'parent' | 'admin'` (while waiting) and `agreed?: true`;
`waitingOn` lists the people who may still agree.

**The inbox.**
- `GET /api/me/approvals` → `{waiting: ProfileChangeItem[], agreed: ProfileChangeItem[], count}`: changes to
  the member's page, or to their account-less children's, that wait for their answer (`waiting`), and those
  they agreed to that now wait for an administrator (`agreed`). `count = waiting.length`.
- `GET /api/me` gains `approvalsWaiting: number` (the navigation badge).
- `POST /api/me/approvals/{id}` `{decision: 'approve' | 'reject', note?, acceptCurrent?}` → `{change:
  ProfileChangeItem}`. A turn-down needs `note`, 3 to 300 characters (`400 reason_required`).
  `404 not_found` for a change that is not waiting for the caller (their own proposals included),
  `409 already_decided`, `409 changed_since` (with `now`; send `acceptCurrent: true` to apply it anyway).
  Whether an administrator has to agree as well is asked of the page as it is at that moment, in the transaction that writes (`acceptCurrent` does not answer it): a change sent while
  the field was empty, and answered once an administrator has recorded a value, is agreed to and goes on waiting.
  The sender reads the outcome and the reason in My suggestions, and can withdraw while it waits.

```ts
interface ProfileChangeItem {
  id: string; personId: string; person: PersonBrief | null;
  summary: string;                 // "Born: 13 Mar 1975"
  before: unknown; after: unknown; // the part of the page as it is now, and as the change would leave it (null: added / removed)
  sources: SourceRef[]; sourceLines: { ref?: string; title: string; n?: number; url?: string; citation?: string; quote?: string }[];
  // a source already in the record: its own title, its number (n) and link; the sender's note as citation
  created: string; by: { name: string; person: PersonBrief | null; mine: boolean };   // name: the account's; person: the sender's entry in the tree (its display name)
  state: 'waiting' | 'applied' | 'declined' | 'withdrawn';
  needs: 'subject' | 'parent' | 'admin'; expected: PersonBrief[];
  agreed: { person: PersonBrief | null; role: 'subject' | 'parent'; at: string | null }[];
  critical: boolean; unverified: boolean; note?: string; decidedRole?: string; decidedAt?: string;
  lifeStory?: LifeStoryReview;     // a change of fields.narrative ("Life story in one document")
}
```

`before`/`after` per op: `fields` → `{<key>: value}` (born as `{d?, p?}` with the parts sent);
`name-add` → `null` / `{kind, full, fromYear?}`; `name-remove` → `{kind, full, fromYear}` / `null`;
`life-add` → `null` / the item; `life-edit` → the line as shown / the item; `life-remove` → the line /
`null`; `portrait` → `{mediaId}` / `{mediaId}`.

**Administrators.** Every suggestion of kind `profile` in `GET /api/admin/suggestions` (and in `GET
/api/suggestions`, the sender's own) carries `profile: ProfileChangeItem`, the tidy form for the page.
`POST /api/admin/suggestions/{id}/decision` settles it whoever else was asked; turning down a profile
change takes an optional `note` (see "Reviewing suggested changes").

**Applying.** Through `planProfileChange`, as on one's own page: the site-field marks and the import's
protection apply, lines made are of origin `site` with the proposer as `contributed_by`, the change log's
entries carry the approver's account and the reason "Proposed by account …; agreed by the person (account
…)" / "…; approved by an administrator (account …)", and the `was` check runs at the time of the decision.

**Emails** (core/notices.ts `profileMessage`; not security notices; never failing the request; nothing
sent to an account that is not active, nor to anyone without an account): to each person who may agree,
once per change, "A relative suggested a change to a page" with who, how many changes wait and, for a set,
on whose page, and a link to `/changes-to-my-page`; to the sender when the person, a parent or an
administrator decides: approved, or not accepted (with the reason when an administrator typed it, else saying whether one was given), with a link to
`/my-suggestions`. No email when only administrators answer.

**No email carries words a member or an assistant wrote**: not the change in words, not a set's summary, not
a reason for turning one down that a relative typed about their own page, or that an administrator's assistant wrote. Any of them could be a
warning of the sender's own invention with a web address, arriving from the site's address. They are read on
the site. A name is the record's for a linked person; where only what the account holder typed is to hand, it
reads "A relative who gives their name as “…”", cut to 40 characters. Every name in such an email loses
anything that reads as an address (a scheme, `www.`, `@`, a path, a domain, numbers with dots), and a typed
one its figures too. **The one exception is a reason that an administrator typed on the site** for turning
something down (a change to a page, changes of a set, a tag on a picture): it stands on a line of its own as "The
administrator wrote: “…”" ("Why: …" for a tag), escaped, without line breaks, cut to 300 characters, at most five of
them for a set (each once, with how many of the changes it is about). Every decision tells the message who decided and how
(`DecidedBy`: `{role: 'admin' | 'member', via: 'web' | 'mcp'}`); only `admin` with `web` lets the words through, and
otherwise the email says that the reason is under My suggestions.

**Contract fixes.** `GET /api/people/{id}`: `sources` also holds the sources that `fieldSources`, and the
names and lines added on the site, cite. `header.pictures[].url` in `ProfileEdit`: an address the page
can show (`/api/media/file/<name>`); `photo` stays. A tag answer that made a person carries `personId` and
`person: PersonBrief`; `POST /api/admin/suggestions/{id}/decision` answers `{suggestion, personId?,
person?}` when the approval made or linked a person.

### Every fact of a page, editable where it stands

Owner (25 Dec 2026): "admins can just edit"; suggesting an edit should "keep the same view but make the
fields editable". So every fact the profile page draws has an op behind it, and `GET
/api/people/{id}/profile` describes each in one shape. No migration.

**What the page shows, and what changes it.**

| Fact on the page | Key | Op | Notes |
|---|---|---|---|
| Name | `field:name` | `fields.name` | critical; cannot be emptied |
| First name | `field:given` | `fields.given` | part of the name: the rules of `name` (see "Names in parts") |
| Middle names | `field:middle` | `fields.middle` | as the first name |
| Surname | `field:surname` | `fields.surname` | as the first name |
| Suffix (Jr., III) | `field:suffix` | `fields.suffix` | as the first name |
| Nickname | `field:nickname` | `fields.nickname` | as the first name |
| Middle names at birth | `field:birthMiddle` | `fields.birthMiddle` | critical when set (one only read from the name is not) |
| Birth surname | `field:birthSurname` | `fields.birthSurname` | critical when set |
| Sex | `field:sex` | `fields.sex` | critical when recorded (U is empty); cannot be emptied |
| Other names ("Also recorded as") | `name:<id>` | `name-add`, `name-remove` | record names removed after an administrator's check; titles and the structured files' names read-only |
| Portrait | `portrait` | `portrait` | the person or an administrator |
| About | `field:about` | `fields.about` | the person's own words; an administrator may only empty it, with a reason (`note`) |
| Born (date, place) | `field:born` | `fields.born` `{d, p, cc?, rg?}` | each part critical when it has a value |
| Died (date, place) | `field:died` | `fields.died` `{d, p, cc?, rg?}` | for someone marked living: a death report (below); else critical when it has a value. `cc`/`rg` go to the place row |
| Buried (place, memorial page) | `field:buried` | `fields.buried` `{p, u, cc?, rg?}` | each part critical when it has a value |
| Living | `field:living` | `fields.living` (`true`/`false`) | `false` for someone marked living: a death report |
| Life story (summary line and paragraphs) | `field:narrative` | `fields.narrative` | one markdown document ("Life story in one document"): critical when it has a value |
| Evidence ("The record") | `field:evidence` | `fields.evidence` | the research's text: critical when it has a value |
| Where the paper runs out | `field:wall` | `fields.wall` | as evidence |
| Research note | `field:changes` | `fields.changes` | as evidence |
| Timeline lines | `life:<person>:t<i>` | `life-edit`, `life-remove`; new lines with `life-add` (`type: 'event'`) | the research's: critical. An edit or removal changes the record's `timeline` (marked) |
| Homes ("Lived", homes in a life) | `life:<id>` | `life-add`, `life-edit`, `life-remove` | as before (a research home leaves `lived`) |
| Life events (milestones), work | `life:<id>` | `life-add`, `life-edit`, `life-remove` | as before |
| How sure the record is (the grade pill) | `field:status` | `fields.status` | an administrator's judgement only (`400 invalid_change` for anyone else) |
| Branch | `field:group` | `fields.group` | an administrator only |

Read-only on the page, and why: the relation line, the Ahnentafel number and the line of descent are
worked out from the family links (they change when the links do, in phase 3); `years` is the research's
own wording of the dates (composed from born and died once those are changed on the site, see
"Lifespans"), shown only when born and died say nothing; "Updated from a suggestion" is a
mark of history; family connections (parents, partners, children) are in "Family connections (phase 3)" below; the married lines are the partnerships; chapters,
journeys, service records, places to visit, ends of line and tasks, records that disagree, ties to other
people, the people a household enslaved, and the sources list have their own editors and proposals; the
pictures are tagged in the photo viewer.

**The order of the page.** A wide window has the main column with the family and the tree of the relationship
beside it. In one column (900 px and under) the page runs: heading, that tree (folded and closed), family, About, life story and its sources, life over time, pictures, stories, the record, other names, service,
places to visit, what would help, research note, and the sources (folded) last. The document is in the order of
the screen in both (`web/src/person-parts.ts`); when the window changes from one to the other, the parts are moved
as they stand (`web/src/person-layout.ts`). In one column a source number opens the list at its entry, and Back,
or the entry's own link, returns to the number.

**How they are related.** A page draws how the person is tied to the starting person wherever its heading says
a relationship and the drawing has at least three people (a parent, child, husband or wife alone needs none).
It is drawn from the very people the words were worked out through (`web/src/kinship.ts`), so the two agree.
- A direct ancestor or descendant: one line, the elder on top.
- Other blood relatives: the shared ancestor on top (both of the couple when both branches come down from both,
  one for a half relationship), then two branches side by side, down to the person and down to the starting
  person.
- By marriage: the same, with the marriage a double line and the word "married" ("partners" for a partnership);
  under a couple in one line, the child is said to be whose. A step tie (a step-brother) has two branches whose
  heads are married.
- Through a possible parent: drawn whether or not leads are switched on, that step broken and "not proven".

The starting person reads "You" when they are the member. Headings: "Line of descent" for a direct line, else
"How you are related" or "How … is related to …"; folded on a phone: "Family tree: from … down to …", or
"Family tree: how … is related to you".

**Death reports (owner's rule 7).** For anyone but an administrator, setting a died part on someone marked
living, or `living: false`, is a report; about someone else, so is any change that tells of it (`core/deaths.ts`
`deathsReported`, one reading for every kind of change): a burial, a partner link that ended by a death (of either of
the two, where neither is on record as dead), a line of the life that is a death, a burial, a funeral or an obituary
by its title, its outcome or a sentence of its text, a service that ended so, a battle it happened in. Someone counts
as living who is marked so, and besides anyone without a recorded death who has an account or is a child. Text written
to be read (a life story, the evidence, a caption, a journey's or a picture's note, a change's own note) is not judged.
A report waits for administrators
only (`approvals` empty, `needs: 'admin'`), is never in the person's inbox, `pending` or email (nor a
parent's), and neither is anything sent with it: every part of the same change, and every change of a set that
rests on the set's own sources, goes to administrators the same way, for the sources and the note tell of the
death too. (Nor are the partner whose link it is, or the parent who answers for a child, asked or told. A structured
record in the set that says it, a rival date of death for one, counts as well.) (On the member's own page the report is split from the rest.) It needs a source (`400 source_required`; a link to a death record online, a written citation;
"I know this myself" alone is accepted and marked `unverified`), and its `ProfileChangeItem` carries
`deathReport: true`. An administrator sets it directly. Setting died on someone already not living
follows the ordinary rules.

**Administrators just edit.** An administrator's change applies at once to any page, closed branches
included; sources and a reason are optional, and a reason given in `note` is kept on every change-log
entry it writes. A removal (`name-remove`, `life-remove`, `paragraph-remove`, `connection-remove`) needs no
`reason` from an administrator (it is kept in the change log when given; a member's removal still needs 3
to 300 characters). They may set the portrait, the grade and the branch. About on someone else's page: only
`about: null`, with a `note` (`400 invalid_change` / `400 reason_required`) — the one reason still required
of an administrator, because it takes away the person's own words, which no source or import can bring
back, and the person can then be told why.

**New ops.** `paragraph-add {text, index?}` (`index` 0-based, default the end), `paragraph-edit {index, text,
was}`, `paragraph-remove {index, reason, was}`; `was` is the paragraph as shown (`409 changed_since` with
`now: {index, text}` when it differs). `fields` gains `died`, `buried`, `living`, `summary`, `evidence`, `wall`,
`changes` (texts at most 6000 characters, plain, `null` empties) and, for administrators, `status`
(`confirmed | probable | lead | rejected | unknown`) and `group` (a branch id or `null`). A text change needs a
source from anyone but an administrator. `ProfileChangeItem.before/after`: paragraphs as `{index, text}`;
the new fields as their values (parts as `{d, p}` / `{p, u}`).

**The per-fact description** (all additive):
- `Field<T>` gains `key`, `removable`, `origin: 'research' | 'site' | 'own'`, `waiting: string[]` (ids of the
  waiting changes about it the caller may see, in `pending`), `alsoAdmin?: true`, `report?: true` (died,
  living: a change is a death report for this caller), and `parts` for died and buried too.
- `onChange` is now `'at-once' | 'admin' | 'subject' | 'parent'`: on someone else's page, who answers first
  (with `alsoAdmin: true` when an administrator decides as well, for a critical fact that has a value); on
  one's own page and for a parent of an account-less child, rule 1 (`at-once` / `admin`); an administrator:
  `at-once`; a self-confirmed member: `admin`; a death report: `admin`.
- `ProfileEdit` gains `living`, `texts: {summary, evidence, wall, changes}`, `paragraphs: ParagraphView[]`
  (`{key, index, text, sources, editable, removable, onChange, alsoAdmin?, origin, waiting}`), `status`, `group`,
  `lists: {names, life, paragraphs}` (each `{canAdd, onChange, alsoAdmin?}`), and `facts: FactView[]`: every
  fact above in one list, `{key, label, op, value, editable, removable, onChange, alsoAdmin?, sources, origin,
  waiting, hidden?}`. `died` and `buried` are now editable.
- `header.names[]` gain `key`, `factOrigin`, `removable`, `waiting`, `alsoAdmin?`; `life[]` gain `key`,
  `factOrigin`, `removable`, `waiting`, `alsoAdmin?` (`pending` on a life line keeps its meaning: a "My story"
  line waiting for an administrator).

**The import.** The new fields are marked like the others (`evidence`, `wall`, `changes`,
`timeline`, `died.*`, `buried.*`, `living`, `status`, `group`), so the import keeps the site's value (the summary and paragraphs: "Life story in one document"); a list the
research changes again (paragraphs, timeline) is kept as one rival text (`alternate_fact`, origin
`import-kept`, the lines as `date: text` joined by blank lines, at most 1,000 characters).

### Life story in one document

Owner (25 Dec 2026): the summary line and the paragraphs are one "nice text editor section", with "markdown
under the hood for the whole section as one stored place", shown formatted and "editable as one section, not
as pieces". The other texts (evidence, where the paper runs out, research note) and About are separate.
Owner (26 Dec 2026): "Honestly those can just use the same formatting as stories, including inline images
and such." Server: `core/story-md.ts` (the format, and what is refused), `core/narrative.ts` (the parser, and
the old form), `db/narrative.ts` (storage), `core/profile-changes.ts` (changing it). Migration 010.

**The document.** `narrative`: markdown, at most 20,000 characters, `null` (or absent) when there is none. It
is a story's document ("Chapters as one markdown document"; the grammar is the header of `core/story-md.ts`)
checked by the same validator: headings, lists, quotes with who said them, pictures of the record, cards for
people, places to visit and journeys, links to people, source marks `[^12]`. What differs (`LIFE_STORY`): the
limit, and that it needs no paragraph (a summary line alone will do). Its first `# ` line is the summary line.

**The old form is derived.** `summary` is the first `# ` block as plain text. `bio` (the profile's
`paragraphs`) is every other block in the safe inline form (`<b>`, `<i>`, `&amp;`, `&lt;`, `&gt;`): headings and
further `# ` blocks as bold lines, list items as `• …` / `1. …`, a quote in “quotation marks” with who said it after
it, a link as its text followed by the address in brackets. Both are clean words: a source mark goes (with the
space before it, where a stop follows), a picture and a card say nothing, and a link to a person is its words.
Both are stored beside the document (`fh.person.summary`, `biography`), so
search, the static build, MCP tools and older pages read them as before. A story the research wrote keeps the
research's own `summary` and `bio`. Composing goes the other way (`composeNarrative(summary, bio)`: markdown
characters escaped, `<b>`/`<strong>` → `**`, `<i>`/`<em>` → `*`); deriving from the composed document gives the
values back. Where styles cross in a way asterisks cannot say, an italic is given up, never a word.

**Reading.** `GET /api/people/{id}` carries `person.narrative` (absent when there is none). While the column is
empty it is composed from `summary` and `biography`. When an administrator has hidden `summary` or `bio`, the
document served holds only the other, and the profile offers no document to edit. Beside it, whenever there
is a narrative, stands what is needed to draw it (`GET /api/people/{id}/profile` has the same `lifeStory`):

```ts
lifeStory: {
  refs: { people: {"<id>": PersonBrief}, media: {"<id>": Media}, visits: {"<id>": VisitEntry},
          journeys: {"<id>": JourneyBrief}, sources: {"<n>": Source} };   // as a chapter's `refs`
  sources: Source[];   // those the text marks, in the order it first marks them (the first is the reader's 1)
}
```

Only what is in the record is there. The sources it marks are also among the page's `sources`, and in
`fieldSources.narrative`, followed by those given for the text as a whole.

**The profile.** `texts.narrative` is a `Field<string | null>` with key `field:narrative`, listed in `facts` as
"Life story" (`op: 'fields'`). `field:summary` and `paragraph:<i>` are no longer in `facts`; `texts.summary`
and `paragraphs` are still served for older pages, with `lists.paragraphs.canAdd: false`.

**Changing it.** `fields.narrative` (a string, or `null`) with `was.narrative`, the exact string served
(otherwise `409 changed_since` with `now: {narrative}`). Line endings become `\n`, trailing spaces and the empty
lines at both ends go; nothing else is rewritten. Not with `fields.summary` in the same change. The request may be
up to 256 KB. What is new comes beside `op`, in the shapes stories use:

```
{ op: {op: 'fields', fields: {narrative}, was: {narrative}},
  sources?: [{ref?, kind?: 'link', title, url, citation?, quote?} | {ref?, kind?: 'citation', title, citation, quote?}
             | {kind: 'existing', n, note?} | {kind: 'self', note?}],          // at most 20 (any other change: 10)
  pictures?: [{uploadId, caption?, date?, place?: "town"|{name, cc, rg?}, people?: [ids]}],
  note? }
```

- **Sources.** The text marks one that comes with it by its `ref`, `[^mill-deed]`, and one of the record by its
  number, `[^12]`. `kind` may be left out: a source with a `url` is a link, one with only a `citation` a
  citation. Marking a source of the record that the text before did not mark counts as saying how you know: the
  server adds it to the change's sources as `{kind: 'existing', n}`. One the text does not mark is for the whole
  of it. When the change is applied (at once, or on approval), each new source becomes one of the record by the
  stories' rules ("Sources that come with a story": the same address, else the same title and citation, is the
  same source) and its marks become `[^n]`, in the one transaction and logged with it. The person then cites,
  for `narrative`, every source the text marks, then those for the whole of it: the ones given now, or, when
  none is, the ones it had.
- **Pictures.** `![caption](picture:<id>)` shows one the gallery has: that is text. A new one is uploaded
  (`POST /api/uploads`) and written `![caption](upload:<upload id>)`, at most 10 at a time, with what is known of
  it in `pictures`; without `people` it is of the person whose page it is. As with a story, `upload:` exists only
  in the request: the picture is stored waiting (`review = 'pending'`) before the change is, and the reference
  rewritten to `picture:<its id>`. It joins the gallery when the change is applied.
- **Who.** The rules are those of the research's texts: a member's change to an existing story waits for an
  administrator and needs a source; filling an empty one applies at once on one's own page (with a source); an
  administrator's applies at once, source and reason optional. **A change that brings a new picture waits for an
  administrator whoever sends it, unless an administrator does**, and as one piece with everything sent with it;
  on someone else's page the person is still asked first. Turned down, withdrawn or removed, its pictures are
  deleted and no source of it is made. An assistant names a new picture by its web address ("Files an assistant
  names by their web address"), its change waits whoever's it is, and it cannot keep one that brings a picture
  (`needs_person`); taking a picture's line or a mark out of the text is an edit of the text.
- **Refusals**, with nothing written: `400 invalid_change` for the text, naming the line (`line 3: the mark
  [^deed] has no source. …`, `line 1: source 99 is not in the record.`), its length and control characters;
  `400 invalid_source` for a listed source (`sources[1]: the ref "mill-deed" is given to another source too. …`);
  for a picture `400 invalid_upload`, `invalid_person`, `invalid_input`, `street_address`, `too_many`, `429
  too_many`. Taking back the change that made a source is refused while a life story marks it (`409 in_use`).

**The old ops still work.** `fields.summary` and `paragraph-add|edit|remove` change the document: blocks
that still say what they said are kept as written, only what differs is composed anew; pictures and cards stay
where they stood, and a paragraph written in the place of another keeps its source marks. Their `was` compares
with the derived values. The record editor, approved suggestions and undo, which write `summary` and `bio`,
go the same way.

**Review.** A change of the document has `before`/`after` `{narrative: string | null}`, the summary "Life
story: rewritten | added | removed (+120 / −40 characters)" and `key: 'field:narrative'`. A change of the old
form keeps its own `before`/`after`, and its `keys` are `['field:narrative', 'field:summary' | 'paragraph:…']`,
so it is found under the story (`key` is the first).

A change of the document also carries, wherever a `ProfileChangeItem` is given (`review` of the profile, the
review sets, the approvals, the history, the administrators' lists):

```ts
lifeStory: {
  blocks: { op: 'same' | 'added' | 'removed' | 'changed'; before?: string; after?: string }[];  // as story-diff
  words: { before: number; after: number };
  refs: { people, media, visits, journeys, sources };   // what either side points at, as above
  newSources: { ref?: string; title: string; url?: string; citation?: string }[];
  newPictures: { id: string; caption?, date?, place?, people?: string[], w?, h?, url: string | null }[];
  sources: { added: number[]; removed: number[] };      // sources of the record whose marks come in, go out
  pictures: { added: string[]; removed: string[] };     // ids, the new ones among `added`
}
```

`newSources` and `newPictures` are what came with the change, until it is kept (then both are empty, and
`after` has the numbers). A new picture's `url` is for its sender and administrators; `null` for the person
asked, who cannot open it before an administrator has looked at it, and once it is gone. `ChangeView` has
`pictures` (without `url`); its `op` stays as it was sent, marks by `ref` included.

**Links under review** (`web/src/review-links.ts`). A link shows only its words, so wherever a text is read
before it is approved, and never on the published page, each link to another site is followed by where it
goes: the host, as a browser would go there (a name before `@` is not it, a letter of another alphabet shows
as `xn--…`, a long host is never cut). In a change to a life story or a new version of a story, a link whose
words led elsewhere in the text as it is reads "Goes somewhere else now: <address> (was <address>)", and one
that is new, also in a paragraph that is all new, "New link: to <address>": words, not colour alone. Text
that only moved, or other words for an address the text already had, is not marked. The line that sums the
change up counts them ("1 link now goes somewhere else, 2 new links"): on the change card after the
summary, in the review above the comparison. A part with a marked link is not folded away. A new story marks
each of its links as new; the whole of a new version, as it would read, only says where they go. A source
is shown with its address under the title its sender gave it (the review, the change card, "What you sent",
a previewed story), and a picture's "Found on" shows the address the same way.

**The import.** It composes the document from the research's summary and biography for every person whose
story was not changed on the site. A story changed on the site is marked `narrative` in `site_fields` and kept
whole; where the research's document then differs both from what the site replaced and from the site's, it is
kept in `fh.person.narrative_research` (and the summary or paragraphs that moved as rival values in
`alternate_fact`, as before, each at most 1,000 characters). Changes made before migration 010 are marked
`summary` and `bio`: on the first run, what was changed on the site stays, what was not is taken from the
research, the two make the document, and from then on it is the site's. The next change on the site folds the
old marks into `narrative`. The same run fills the column for everyone else (`ImportReport.narrativesFilled`).

### Family connections (phase 3)

By hand a confirmed member's apply at once, a new person and a removed link included; who agrees, below, is about what waits.

Owner: "only allow direct connection updates to the person (grandparents should be done on the parents
page)"; a new person gets "a quick fill out … searching for existing folks supported too"; rule 3: a
connection both members agree to applies without an administrator; a new person, or removing a
connection, always waits for an administrator; "admins can just edit". Server: `core/profile-links.ts`,
`core/profile-changes.ts`. No migration (008's `other_person_id`, `approvals`, `origin` carry it).

**Ops** on `POST /api/people/{id}/profile/changes`, always between the page's person and one other:
- `connection-add {relation: 'parent' | 'partner' | 'child', other: {personId} | {newPerson: {name, born?, died?, sex?, living?, note?}}, kind?, start?, end?, allowUnusual?, allowDuplicate?}`.
  `kind` for a parent or child: `birth` (default), `adoptive`, `step`, `foster`; for a partner: `marriage`
  (default), `partnership`. A partner also takes `start: {d?, p?}` and `end: {d?, reason?}` (`reason`:
  divorce, death, separation, annulment, other); a parent link has no dates of its own (`400`).
  `newPerson` is the photo tags' shape (core/tag-people.ts `validateNewPerson`).
- `connection-edit {relation, otherId, kind?, start?, end?, was}` — `was` is the link as shown (`value` in
  `connections`): `409 changed_since` with `now` when it differs.
- `connection-remove {relation, otherId, reason}` (3 to 300 characters).
- Anything else (`grandparent`, an in-law, a cousin): `400 invalid_change` ("open that person's page").
  **Brothers and sisters stay derived**: they are the people who share a parent; `relation: 'sibling'` is
  only an add, planned as parent links ("Adding people, and ended marriages").

**Clean links** (refused in plain words): nobody their own parent or partner (`400 invalid_change`); a
circle of descent (`409 would_loop`); a third birth parent (`409 too_many_parents`, "choose adoptive, step
or foster"); parent and partner of the same person (`409 conflict`); the same link twice (`409
already_connected`); a removed or merged person (`404 unknown_person`).
None of these tells a member of a link that an administrator has hidden (or a parent who is): for them and their
assistants it is as if it were not there, and the change waits, never applied without an administrator, with nobody
else asked where such links are hidden on either page. An administrator's review has `hiddenLink: [sentences]` on it,
and keeping it is refused (`409`, saying what is hidden) until the link is shown again. Dates: a birth parent born the same year
as or after the child when both dates are exact: `400 implausible_dates`; a birth, adoptive or foster parent
under 12 or over 75 at the birth (or a birth parent born after the child where a date is uncertain), or a
step-parent not older than the child: `409 unusual_dates {parentBorn, childBorn, parentId?}`, which the caller
confirms by sending again with `allowUnusual: true`. A new person: `409
namesake_exists {candidates}` when someone of that name is in the record; a member's `allowDuplicate`
sends it on to an administrator, whose approval checks again (`allowDuplicate`, or `existingPersonId` to
link someone in the record instead); an administrator's own `allowDuplicate` makes the person at once.

**Who decides** (`proposeLink`, reasons in the code; an administrator's change applies at once):
- each of the two people is a side, answered as `whoApproves` decides for that person (themselves with a
  confirmed account; a parent with one for an account-less child; otherwise an administrator);
- the proposer's own side counts as agreed (they are that person, or the parent answering for them); a
  third member's proposal asks both;
- when every side has agreed the link applies with no administrator (`decided_role: 'members'`), and the
  administrators get an `admin-notice` of type `connection-agreed` (`{accountId, personId, refId}`);
- an administrator decides in the end (after the sides have agreed) for: a new person, every removal, a
  change of kind or dates to a link the research made or that a document supports, a side nobody can answer
  for (no confirmed account, a child without a parent account, someone who has died), and a proposer whose
  own link is only self-confirmed;
- sources: required from members for adding and changing ("I know this myself" is allowed, and marked
  `unverified` unless the proposer is one of the two people and the other answers);
- a waiting link is listed in each side's inbox (`GET /api/me/approvals`; `other_person_id` finds it), and
  each side answers once (`POST /api/me/approvals/{id}`; `409 already_decided` for a side that has).
  Emails as for other changes: to each side's people who have not agreed; to the sender when decided.

**Applying.** Links are written with `origin = 'site'` (graded `probable`, with their citations and
change-log entries `parent_link` / `partnership`, undoable from the change log). A new person is made as an
approved tag makes one (`planNewPerson`: graded `probable`, unattached, with its own change-log entry; its
`evidence` says it was named on a page), then linked. Removing a link made on the site deletes it (its
citations kept in the log entry); removing one the research made (changed here since or not: any link with no
`create` entry of the site's in the change log) grades it `rejected` with `origin = 'site'`, so it leaves the
tree and the import never brings it back. A changed research link becomes the
site's (`origin = 'site'`) and the import leaves it alone. Every write moves the tree version, so every copy
of the function reloads the people index (parents, partners, children of both ends) on its next read; the
answer to the change carries the page again (`profile`), and `/api/index` has a new `etag`. The research's
stored generation and relation labels are not recomputed (the page works relations out from the links).
Step relations are not derived from a partnership made on the site; a step-parent is added as a parent link
of kind `step` ("Adding people, and ended marriages").

**Answers.** As for other changes: `200 {applied: true, change, profile, personId?, person?}` (an
administrator's change, or a link both sides had agreed to already — e.g. a parent linking themselves to
their own account-less child), `202 {applied: false, change}` otherwise. `personId`/`person`: the person
made. `POST /api/admin/suggestions/{id}/decision` answers `personId`/`person` too when the approval made one.

**`GET /api/people/{id}/profile`** gains `connections: ConnectionFact[]` and `lists.connections`:

```ts
interface ConnectionFact {
  key: string;                       // "connection:parent:gus"
  relation: 'parent' | 'partner' | 'child';
  person: PersonBrief | null; kind: string; role: string;   // role: "mother", "adoptive father", "wife", "son"
  grade: string;
  start: { d: string | null; p: string | null } | null;     // partners only
  end: { d: string | null; reason: string | null } | null;
  value: Record<string, unknown>;    // what `was` compares: {kind} (+ start, end for a partner)
  editable: boolean; removable: boolean;
  onChange: Outcome; alsoAdmin?: true;                       // changing its kind or dates
  onRemove: Outcome;                                         // removing: always ends with an administrator
  sources: number[]; origin: 'research' | 'site'; waiting: string[];
}
lists.connections: Record<'parent' | 'partner' | 'child', { canAdd: boolean; onChange: Outcome; onNewPerson: Outcome; alsoAdmin?: true }>
```
A step relation the research derived from a marriage is not listed as a link of its own. `facts` lists
each link too (`op: 'connection-edit'`). For adding, `onChange: 'subject'` means "the other person, or an
administrator when nobody can answer for them"; `onNewPerson` is `admin` (an administrator: `at-once`).

**Readable items.** `ProfileChangeItem.summary`: "Add a parent: Greta Voss (mother)", "New person: Juno
Reed, as a child of Bea Alder", "Change the link to Lee Alder: partnership", "Remove the link to Lee Alder:
<reason>"; `before`/`after`: `{relation, person, kind, start?, end?}` (a new person as `newPerson`); `link:
true`; for administrators, a new person's item carries `candidates` (namesakes first), as the tag queue does.

### Adding people, and ended marriages

Owner (25 Dec 2026): "we should make sure to have the ability to add people though, including on people's
pages (no parents, step parents, children, etc.) don't forget to support divorces and such too". The
"Suggest a change" page is retired: the free-form routes (`/api/suggestions`) stay, and nothing the server
sends links to that page (emails link to the inbox, My suggestions and pictures). One migration,
`011_partnership_end_place.sql` (`fh.partnership.end_place`); run it before the code that reads it.

**Parents.** `connection-add {relation: 'parent', kind}` adds a first or second birth parent, or an
`adoptive`, `step` or `foster` parent beside them (`child` with the same `kind` from the parent's side). A
`step` link is stored as the research stores a step-parent who married in after the birth, so
`person.steps` holds `{id, via?, kind: 'step'}`; `via` is the step-parent's marriage to a birth or adoptive
parent, found when the record is read (the partner link is never entered again). Where the research derived
a step relation for the same two from a marriage (not shown in `connections`), the add takes that row over:
one relation, never two.

**A child with both parents.** `connection-add {relation: 'child', other, coParentId}`: both parent links, of
the same `kind`, in one change (the father's first for a new child). A link that exists already is left as it
is and only the other is made (`409 already_connected` when neither is missing). Every check and the
`unusual_dates` confirmation look at both parents (`coParentId` elsewhere: `400 invalid_change`).

**A brother or sister.** `connection-add {relation: 'sibling', other, kind?: 'full' | 'half',
sharedParentIds?}` on the person's own page adds `other` as a child, by birth, of their birth parents on
record: all of them for `full` (the default), the one named for `half` (needed when there are two). The ids
are settled when the change is sent and kept with it. `409 no_parents` when no parent is on record ("Add a
parent first"). Summary: "Add a sister: Juno Reed (a child of Gus Alder and Ivy Alder)".

**Who decides these.** As "Family connections": the two people of each link made are sides. So a child of two
has three sides (both parents and, when in the tree, the child); a brother or sister's sides are the shared
parents and, when in the tree, the brother or sister, never the person whose page it is unless they answer
for one of those. The proposer's own side counts, one answer speaks for every side its giver answers for, a
side nobody can answer for and a new person end with an administrator, and when every side agrees it applies
(`decided_role: 'members'`). Each of those pages finds the change (`proposed.people`): pending, inbox,
history and `attribution`.

**Someone on their own: `POST /api/people`** `{name?, given?, middle?, surname?, suffix?, nickname?, birthMiddle?, birthSurname?,
born?, died?, sex?, living?, note?, sources?, link?: {relation, personId, kind?, coParentId?,
sharedParentIds?, start?, end?}, allowDuplicate?, allowUnusual?}`. `name` or `given`/`surname`; parts given
are kept as parts ("Names in parts"), and `connection-add`'s `newPerson` takes them too. `born`, `died` are
date text.
- With `link` (`relation`: what the new person is to `personId`) it is `connection-add` of that new person on
  `personId`'s page, with its rules (a member says how they know: `400 source_required`) and answers.
- Without: an administrator's is made at once, `200 {applied: true, change, personId, person}`; a member whose
  link an administrator confirmed (`403 link_unconfirmed` otherwise) gets `202 {applied: false, change}`, a
  suggestion of kind `profile` with no person (`op: {op: 'person-add', person}`, `key: 'person:new'`), in My
  suggestions and the administrators' queue (with `candidates`, namesakes first). `POST
  /api/admin/suggestions/{id}/decision` approves it (optionally with a corrected `person`, or
  `allowDuplicate`) or turns it down. `sources` are optional and cited for the person.
- A namesake: `409 namesake_exists {candidates}` unless `allowDuplicate`, as for a link.

**Ended marriages and partnerships.** `connection-edit {relation: 'partner', otherId, start?: {d?, p?} | null,
end?: {d?, reason?, p?} | null, was}` sets, changes and clears them (`null` clears the whole part; `was.end`
is compared on the keys sent). An ended link is still a link: a former partner, never removed.
- **A second marriage.** Adding a `marriage` with no `end` while either of the two has a marriage that is not
  ended (no end on the link, and neither of its people has a recorded death) is `409 already_married
  {personId, partners}`, confirmed with `allowUnusual: true`. A partnership is not asked about. Met only when
  a waiting change is decided, it is `409 changed_since` (`acceptCurrent` applies it).
- **Served.** `GET /api/index` and `GET /api/people/{id}` give each person with partners `unions`, beside
  `spouses` and in its order: `{id, kind, start: {d, year} | null, end: {reason, d, year, p?, by: 'link' |
  'death', who?} | null}`. `by: 'death'`: no end is recorded and one of the two has died (`who`: the earlier
  death): "Widow of …". `reason` `divorce`: "Former husband". Order partners by `start.year`.
- **Role words.** `ConnectionFact.role`, a partner add's summary and `GET /api/relationship` between the two
  read "former husband | wife | partner" for a link ended otherwise than by a death, and "late …" when a death
  ended it and the one being named is the one who died (never said of someone living, or of the survivor,
  who stays "wife"). The pages say the same: every wording, here and in the app, is the one set of rules in
  `web/src/kinship.ts` (`say`). Unended links are unchanged, and so are in-law labels and the stored `rel`.
  `/api/tree/relative` words these as `GET /api/relationship` does. A `step` link with no marriage to a parent
  reads "stepfather | stepmother | step-parent" (and "stepson | stepdaughter | stepchild") in both, as in
  `connections`.
- **The record's words.** For an end recorded on the link (not a death), `spouses[].m` ends with it: "1970,
  Dunmere; divorced 1984" (words that say so already are left alone; a marriage with no words of its own
  gets them from its date and place).
- **The life.** `GET /api/people/{id}/life` has, on both pages, `{type: 'event', kind: 'marriage-end',
  text: "Divorced from …" | "Separated from …" | "Marriage annulled" | "Marriage to … ended" | "Partnership
  with … ended", marriage: {partnerId, kind, end}}`; none for `death`, which is its own fact. In `facts`:
  `derived:marriage-end:<partnerId>`, `derivedFrom: connection:partner:<partnerId>`. Marriage and
  marriage-end entries are never flagged as duplicates.
- **Import.** An end recorded here makes the link the site's, which the import leaves alone. The research's
  record has no field for a divorce (a spouse is `{id, married}`, free text), so none is read into `end`;
  words like "divorced 1940" stay in `m` and the link counts as not ended.

### Reviewing suggested changes, and who made and kept each

Owner: "non admins making these suggested changes and admins approving … an admin go through the page and
keep or deny changes (giving reasons for deny if they want that can be logged). we should track who made
the suggestions and who accepted them too". No migration: `fh.suggestion` already holds the proposer
(`author_id`), each agreement (`approvals[].by/at`, with its `side`), the decider (`decided_by`,
`decided_at`, `decided_role`: `self`, `admin`, `subject`, `parent`, `members`, `sender` for a withdrawal)
and the reason (`note`); a change made directly (an administrator's, or the person's own at-once change)
has the same account as proposer and decider. What was missing and is now kept: what a change changed, as
it was then (`proposed.applied.shown = {before, after}`, written when it applies), and an audit entry
`profile-change-declined` (with the reason, when given) for an administrator's turn-down.

**An administrator's "don't keep" needs no reason.** `POST /api/admin/suggestions/{id}/decision` with
`reject` on a `profile` suggestion takes an optional `note` (at most 300 characters); the sender reads "Not
kept by an administrator" (or "…: <reason>"), in My suggestions (`profile.outcome`), and in the email
when it was typed on the site. The
person's own turn-down in their inbox still needs a reason (3 to 300 characters): it goes to a relative,
who should learn why their suggestion about that person was refused. Tag requests keep their required reason.

**Review by page.**
- `GET /api/admin/profile-changes/pages` (administrators) → `{pages: [{personId, person, waiting, from: Who[],
  oldest, deathReport, newPerson, forAdmin}]}`, oldest first: the pages with changes waiting, how many,
  from whom, since when, whether one is a death report or makes a new person, and how many wait for an
  administrator now (the rest wait for the people first).
- `GET /api/people/{id}/profile` gains `review: ProfileChangeItem[]`: the waiting changes the caller may
  review (administrators: all; the person or an answering parent: all but death reports; a sender: their
  own), oldest first, each tied to its fact: `key` (the first of `keys`); something new carries where it
  would appear: `name:new`, `life:new`, `paragraph:new` (with `position`), `connection:<relation>:<id>` or
  `connection:<relation>:new`, and `appearsIn: 'names' | 'life' | 'paragraphs' | 'connections'`. (`pending`
  stays as it was.)
- `POST /api/admin/profile-changes/decisions` `{decisions: [{id, decision: 'keep' | 'decline', note?,
  acceptCurrent?}]}` (1 to 100) → `{results: [{id, outcome, code?, message?, now?}]}`: each decided on its
  own, all or nothing, in order; `outcome`: `applied`, `declined`, `changed_since` (with `now`),
  `already_decided`, or `refused` (`code`/`message`: not a change to a page, not valid, …).
- `POST /api/me/approvals/decisions` (the person's inbox) takes the same `{decisions: [{id, decision:
  'approve' | 'reject', note?, acceptCurrent?}]}`; `outcome` may also be `waiting` (agreed; an
  administrator or the other side still decides).

**Who suggested, who agreed, who kept.** `ProfileChangeItem` gains `proposedBy: Who`, `agreedBy: (Who &
{role: 'subject' | 'parent', side: PersonBrief | null, at})[]`, `decidedBy: Who | null`, `outcome` (in
words: "Kept by an administrator", "Not kept by an administrator: …", "Changed by the person themselves",
"Withdrawn by its sender", "Waiting"), `when` (decided, or sent while it waits), and `key`, `keys`,
`appearsIn?`, `position?`. It also gains `reason?: string`: the sender's reason for a removal
(`name-remove`, `life-remove`, `paragraph-remove`, `connection-remove`, and emptying About, where it is the
change's `note`), absent when none was given. It is served to administrators, the page's person (or the parent answering for
them), the sender and anyone asked to decide the change; other members reading history do not get it. It is not `note`,
which is the decider's reason, served to the sender, the administrators and whoever wrote it. A decided item's `before`/`after` are what it changed then. `Who = {person:
PersonBrief | null, name, accountId?}`: `name` is the person's display name where the account is linked
(else the account's names, marked "(name typed by the account holder)"; never an address); `accountId` for administrators only.

**History.** `GET /api/people/{id}/profile/history?cursor=` → `{changes: ProfileChangeItem[], next: string
| null}`: the page's decided changes (applied, declined, withdrawn; links seen from either end), newest sent
first, 50 a page (`next` is the next `cursor`, null when no older change the caller may see remains; what
the caller may not see is left out before the page is counted, so every page but the last is full; what is hidden is
left out for everyone but administrators, see "The changes kept with a page"). Administrators see everything; the person and a parent who
answers for them everything but death reports about them; anyone else only what was applied, without
declined changes or reasons. A decider's `note` is for the sender and administrators only; a death report is shown to administrators and its sender only.
`404 not_found` for a person not in the record.

**Attribution beside each fact.** Every `Field`, name, life line, paragraph, connection and `facts` entry
gains `attribution?: {proposedBy: Who, decidedBy: Who | null, decidedRole, when, changeId}` for the latest
change made on the site that applied to it (a direct change: the same person proposed and decided it).
Facts as the research wrote them, never changed on the site, have none.

### Change sets, and what an assistant may do

Several changes to one page are sent, checked and reviewed together. Server: `core/profile-changes.ts`
(`submitSet`, `openSet`), `core/change-sets.ts` (the review), `core/removals.ts` (`isRemoval`, `needsPerson`).
Migration `012_change_sets.sql`.

**The right belongs to one connection.** An administrator may let an assistant act with their rights, one at a time;
there is no switch for all of them. A bearer caller's `assistantAdmin` is true exactly when the account is an
administrator's now and this authorization or personal token has the right (`verifyBearer`, which then reads the
account row afresh). It is given by an explicit choice only: a switch on the consent page that is off and is shown to
every administrator (unless the app sends people to an address the site does not know); `admin: true` when a personal token is made; or `PATCH /api/me/connections/{id}` /
`/api/me/tokens/{id}` `{admin: true}` from the account page (`403 forbidden` for a member; taking it away always works).
A member is shown no such switch, and `admin` reads false in their lists whatever is stored. A bearer caller's `isAdmin`
stays false: the right does nothing by itself, and code that acts as the administrator says so on each call
(`{via: 'mcp', asAdmin: true}`).

**When the role goes, the rights go.** Making an administrator a member (`POST /api/admin/users/{sub}/admin`) removes the
stored right of every connection of theirs, and so does the next sign-in or refresh after the role was taken away at the
identity provider (the tools are gone within a minute in any case). Giving somebody the role on the site clears whatever
might be stored as well, so a new or returning administrator starts with every switch off. The connections themselves
stay. A tick on the consent page counts for nothing if the role has gone before the app fetches its tokens. The right is a record of its own (`TOKENADMIN#<sub>`/`grant#<grantId>` or
`pat#<token id>`), so a renewal keeps it, revoking the connection removes it, and taking it away holds from the next
request. Each change is in the audit trail (`assistant-admin-changed` with `detail.connection` or `detail.token`, and
`detail.name`, what the app calls itself or the token's label, and of an app `detail.to` and `detail.host`, where it sends
people; `right: {on, one, name, to, host}` in `GET /api/admin/changes`), and
giving it is emailed to the account. Older entries have no name, and those with neither id are of the account-wide choice
there once was.

**The right to make changes** ("May make changes without review") is a second right of one connection or token, for any member's own, kept and
carried in the same way (`TOKENCHANGES#<sub>`, the same keys): off for every connection there was and every new one, set only in a browser
session by `PATCH /api/me/connections/{id}` / `/api/me/tokens/{id}` `{changes: boolean}`, shown as `changes` in the lists, kept by a
renewal, gone with the connection, and read at every use. It is not on the consent page. The page asks before it is turned on, and once more for an app at an address
the site does not know. Each change of it is in the audit trail (`assistant-changes-changed`) and giving it is emailed to the account
(`assistant-changes-connection`). It does not go with the administrator role. With it a bearer caller has `assistantChanges`, and the tools send `{via: 'mcp', asMember: true}`: what they
send does what the member's own hand would, and no more. It stays `via: "mcp"` all the way, so the rule that every piece cites a source
holds before anything is applied (`400 source_required`). Under `approve-first` it does nothing.

**A member keeps or declines what their own assistant sent** and still waits. `GET /api/me/assistant-changes` → `{sets}` lists it, `GET
/api/review/sets/{ref}` opens it in the same dialog as every review, and `POST /api/me/approvals/decisions` answers, a piece at a time; a
decline needs no reason. What is kept is then the member's own change by hand (`decided_role = 'member'` or `'self'`, `detail.assistant` in the log), so a picture of
somebody with an account goes on to them. A report that somebody with an account has died, and what was sent on the same source, is left to an administrator (`ask_administrator`, `needs_administrator`). In a browser session only: an assistant cannot answer for its member. A member nobody has confirmed keeps what is about their own page only.

**The administrator's tools** (`mcp/admin.ts`) are in `tools/list`, and answered, only while `assistantAdmin`
is true: the review queue, invites for one person, and accounts (list, link, confirm, unlink, disable, enable).
Invites and accounts go through `core/accounts.ts`, as the admin routes do; through an assistant the audit entry
has `detail.via: 'assistant'`, at most 10 invites a day are made (each emailed to the administrator it was made for,
marked `viaAssistant` in the list, and good until it is used, revoked or expires, also when the assistant's right is
taken away: it is that administrator's invite), an invite's code and link are not told to the
assistant (an administrator gets the link with `POST /api/admin/invites/{id}/link`), and no administrator's account is changed
(`cannot_change_self`, `needs_person`). Nor does an assistant link or confirm an account that joined with a group
invite, or that has an identity request waiting (`needs_person`; `list_accounts` marks both `notVerified`: the
name is what the person typed). Not offered: group invites, the administrator role, removing accounts,
second factors, hiding, removing, merging.

**What an assistant's change does** (`via: 'mcp'`), on every path (one's own page, someone else's, a family
link, a shared journey, someone new, a picture):

| | additions and changes | removals and pictures |
|---|---|---|
| without `asAdmin` | wait, for whoever the rules of the site name (the person, a parent, an administrator) | the same |
| with `asMember` | apply at once, with the member as proposer and decider | the same, but for a picture of somebody with an account |
| with `asAdmin` | apply at once, with the account as proposer and decider, `via` and `decidedVia` `mcp` | wait for an administrator on the site |

A removal is `name-`, `life-`, `paragraph-`, `connection-`, `journey-`, `picture-`, `service-` or
`battle-remove`, `journey-leave`, `picture-untag`, a `fields` change that empties a value (sex to `U`
included; `living: false` is a report, not a removal), and a `journey-edit` that leaves a traveller out. With
`asAdmin`, any other change that takes something away waits as a removal does. Whether it does is not read from its
words, nor from the `was` that came with it: the change is planned, and every row as it would be written is compared
with the row that is there, column by column (`core/removals.ts` `takesAway`). It takes something away when a stored
value would be gone (a side effect counts: another unit of a service record drops the regiment that went with the old
one, another war its side, a reworded line of the timeline the year it was given here), when a row would go (a stop, a
traveller, a source of an entry), when a date that has a year would have none, or when a grade or a status would go
down (`confirmed`, `probable`, `lead`, `unknown`, `rejected`). What is read from a value goes with it and does not
count, nor does a value that is only replaced. "Nothing" is one notion everywhere (`there`): `null`, an empty text, a
list or an object with nothing in it, and the words for having nothing, in any case, with or without a remark in
brackets: "unknown", "not known", "not recorded", "none-recorded", "no date", "undated", "n/a", "?", a dash. The
same comparison is made again as the change is applied, so one that has come to take something away waits then.
A source is always needed (as for a member on someone else's page; About and the choice of portrait excepted),
a removal always needs its reason, and a page outside research scope is refused (`403 branch_closed`, no
exception for administrators; one's own page is one's own).

**A set** is 1 to 40 changes to one page with a `summary` (3 to 300 characters) and `sources` used for any
change that brings none. `was` may be left out. A `fields` change of several facts is stored in pieces: the
name and its parts (with the name at birth) together, every other field and each date and place on its own,
unchanged ones left out. All of it is checked against the page as it stands first; if anything cannot be
taken nothing is written: `400 invalid_set` with `errors: [{index, code, message, …}]` (`nothing_changes`,
`duplicate_in_set` for the same part of the page twice, `already_pending` for a part this account has a change
waiting on already, and the codes of a single change). A change applied at once that no longer goes with those
applied before it waits for an administrator instead. Rows of a set do not count against the limits of single
changes; an account may have 10 sets with anything waiting and send 30 a day (`429 too_many_sets`). A journey
sent with `set_id` (`propose_journey`) joins a set of the same account that was sent within the hour and still has
something waiting (`409 set_closed`), and counts against the 50 waiting suggestions like one sent on its own. Each
person asked to agree gets one email for the set.

`submitSet(…, {dryRun: true})` checks a set and answers what would happen (ids empty), writing nothing. Each of
`results` has its `summary`, and `takesOut` when it is, or amounts to, a removal.

**Reviewing.**
- `GET /api/admin/review/sets?state=waiting|done` (administrators) → `{sets: [{id, ref, summary, via, author:
  {name, person}, target: {kind, id, name, url}, created, counts: {waiting, applied, declined, withdrawn}}]}`,
  newest first (`done`: the last 100). `waiting` also has what waits outside any set, of every kind of
  suggestion, with `id: null`: one entry per page it touches (a link is on both people's; a shared journey on
  each traveller's), one per new person, one per anything without a page. `url` is a path on the site, or null.
- `GET /api/admin/review/sets/{ref}` (administrators): the same answer, for one who is linked to nobody and so has no
  member route.
- `GET /api/review/sets/{ref}` → `{set, items, reading?}`: for an administrator the whole set (`ref` is the id, or for
  an entry with `id: null` its `ref`, percent-encoded); for a member the pieces that wait for their own answer
  and nothing of the rest, else `404`. `items` in the order of the page: a `ProfileChangeItem` with `kind:
  'profile'`, or for another kind `{id, kind, summary, details, before: <the record it changes>|null, after: <proposed>, sources,
  created, by, state, removal, setId, via, decidedVia?, note?}`. The summary of a set that reports a death is
  not shown to the person.
- `POST /api/admin/review/decisions` `{decisions?: [{id, decision: 'keep' | 'decline', note?, acceptCurrent?,
  allowDuplicate?, existingPersonId?}], rest?: {setId, reading, decision, note?}}` → `{results: DecisionOutcome[], set: {id, counts} | null}`: the pieces named,
  of any kind, then whatever of the set still waits; at most 100. Decided in the order they were sent, each on
  its own, answered in the order asked. `set` is null when the decisions were about no set or several.
  `allowDuplicate` (someone else of the same name) and `existingPersonId` (this very person) are what the single
  decision takes for someone new; they are not read from an assistant.
- `POST /api/me/approvals/decisions` takes the same `rest`, for the pieces of a set that wait for that member (and the
  `reading` that came with those).
- The sender gets one email per set and call (how many were kept and not, and the reasons an administrator typed); a change outside a
  set keeps its own message. This holds for `POST /api/admin/profile-changes/decisions` too.
- **An assistant decides only what its own administrator sent** (`via: 'mcp'`; `ownPiece` in `core/suggestions.ts`): the
  pieces whose recorded sender (`author_id`, written from the session or token they came with) is the account the
  assistant acts for, whichever of its connections or tokens sent them, or its holder on the site. Anything else, from a
  member, a member's assistant or another administrator, or with no sender on record, can be neither kept nor declined:
  `refused`, `sent_by_others`, and it stays waiting. `rest` covers only the assistant's own part of a set and gives the
  others back with that code. A member's text can therefore ask an assistant for no decision it could make. The tools say it:
  `mayDecide` on every waiting piece; `mayDecide` and `onlyRead` (counts) on every entry of the queue; and
  `waitForAPerson: {pieces, say, url}`, with the address of the review page, in `get_review_set` and `decide_review`. What
  is applied at once, without waiting, is not touched by this.
- Of those, a removal, a change that would take anything out of the
  record as it is at that moment (`takesAway`), a record or journey sent to replace one on record (by its id, or by the service and the battle), a picture, or anything with a file
  attached may be declined through an assistant but not kept: `refused`, `needs_person`. `decidedVia` says how each was decided.
- A piece an administrator has hidden is decided by nobody until it is shown again: `409 hidden` on the site (`refused`,
  `hidden` in a list of decisions); to an assistant, to its sender and to whoever was asked it is `404 not_found`, as an
  id that does not exist. It is in no list or `reading`, and does not count against its sender's limits or as
  `already_pending`.
- `rest` covers only what was read, on the site's routes as through an assistant: `rest.reading` is the mark
  `GET /api/review/sets/{id}` and `get_review_set` give with a set (`readingOf`: a hash of the ids of the set's pieces, decided or not). Without it `400 reading_required`; when a
  piece has been added or taken away since, `409 set_changed` and nothing is decided. Keeping the rest leaves out what
  the site's review leaves out too, a report of a death (with whatever was sent beside it) and someone new who may be in the tree already (`refused`,
  `needs_own_answer`). The site's page never sends `rest`: it names the pieces that were on the screen.

`ProfileChangeItem` and `ChangeView` gain `setId: string | null`, `via: 'web' | 'mcp'`, `decidedVia?`, `removal:
boolean`; a `Suggestion` gains `setId?` and `decidedVia?`. `GET /api/admin/profile-changes/pages` counts a
change on every page it touches.

### Every entry of a life, changeable from the page

Every type of entry "A life over time" can show is changed or removed through
`POST /api/people/{id}/profile/changes`. Server: `core/profile-life.ts` (journeys, pictures, service and
battles, derived entries), `core/profile-duplicates.ts`; homes, events, work, milestones and the research's
timeline lines are the `life-…` ops. No migration.

| Entry of the life | Key in `facts` | Change / remove |
|---|---|---|
| home, event, work, office and other milestone, census or residence line, timeline line | `life:<id>` | `life-edit`, `life-remove` |
| journey | `journey:<id>` | `journey-edit`, `journey-leave`, `journey-remove` |
| picture | `picture:<mediaId>` | `picture-edit`, `picture-untag`, `picture-remove` |
| military service | `service:<id>` | `service-edit`, `service-remove` |
| a battle of a service record | `battle:<serviceId>/<battleId>` | `battle-edit`, `battle-remove` |
| birth, death, burial | `derived:birth`, `derived:death`, `derived:burial` | `derivedFrom: field:born|died|buried` |
| marriage or partnership | `derived:marriage:<partnerId>` | `derivedFrom: connection:partner:<id>` |
| its end (not a death) | `derived:marriage-end:<partnerId>` | `derivedFrom: connection:partner:<id>` |
| a child's birth | `derived:child:<childId>` | `opens: {personId: <childId>, key: "field:born"}`; `derivedFrom: connection:child:<id>` |

**Ops.** `was` is the entry's `value` as shown (the keys sent are compared: `409 changed_since`). Removals
take `reason` (required from a member).

- `journey-edit {id, journey: {title?, kind?, from?, to?, depart?, arrive?, means?, vessel?, route?, summary?, stops?, people?, grade?}, was}`.
  `from`/`to`: text or `{place, cc?, rg?}`; `stops: [{place, date?, note?}]` and `people: [{id, role?, age?, note?}]`
  replace the list (the page's person stays on it). The year of an entry is read from `depart`.
- `journey-leave {id, reason}`: this person is taken off; it stays for the others (400 when nobody else is on it).
- `journey-remove {id, reason}`: the whole journey is hidden. An administrator can show it again (`/api/admin/unhide`).
- `picture-edit {mediaId, picture: {caption?, date?, place?}, was}`; `picture-untag {mediaId, reason}` (this person
  is not in it: their tag, and their portrait if it is cut from it); `picture-remove {mediaId, reason}` (off the site).
- `service-edit {id, service: {conflict?, side?, unit?, organization?, rank?, from?, to?, endedAs?, ended?, fate?, grade?}, was}`
  (`conflict`, `side` are ids; `organization` a name); `service-remove {id, reason}`.
- `battle-edit {id, battleId, battle: {presence?, outcome?, note?, grade?, name?, kind?, date?, place?}, was}` (`id`: the
  service record). `name`, `kind`, `date`, `place` are the battle's own: they change for everyone who was in it.
  `battle-remove {id, battleId, reason}`.
- `life-edit` additions: `item.outcome`, `item.detail` (`{office, party, …}` or a sentence), `item.sector`; left out,
  what is stored stays (`""`/`null` empties it). A line may keep any milestone kind (`census`, `residence`);
  no other line is turned into one. A timeline line cites the sources sent with the edit.
- `grade` in any of these is an administrator's.

**Who decides.** As for every fact (`whoApproves`, rule 1). A member's change waits for an administrator when
the entry was written by the research, rests on a document, or is about others too; on someone else's page the
person is asked first. `picture-remove` always ends with an administrator. A picture the member added
themselves they may re-caption or untag at once. `journey-edit` and `journey-remove` of a shared journey ask
every other traveller with an account (and the page's person, when someone else proposes), then an
administrator; the change shows in `review`, the inbox and the history of each of those pages
(`proposed.shared`, `proposed.people`). Someone hidden is never named among them (`op.others`); with only someone
hidden beside the person, an administrator decides. `journey-edit`, `service-edit` and `battle-edit` by a member say how
they know (`source_required`); a picture is its own evidence.

**The description.** Each is a `FactView` in `facts`, with `removes: [{op, onChange, alsoAdmin?, others?}]`
and `onRemove` (the first of them). A picture still waiting is shown to its sender (`editable: false`, `why`)
and administrators only. Derived entries are `removable: false`; `also` names the life lines the entry carries
(the research's words for the same event).

**The life list follows.** `GET /api/people/{id}/life` now has a `marriage` entry (type `event`, `origin:
record`, `marriage: {partnerId, kind, end}`) for every partner link with a date or a place, and the research's
timeline line about that marriage is folded into it (as birth and death lines are). Its words are the research's
unless the link was changed here and they say another year; how it ended is added in brackets. A birth or death
date changed on the site folds the research's line whatever year it says, and leaves its words out. A
partnership's `start.p` is the place kept only in the marriage's words when it has no place of its own; a change
of its date or place rewrites those words, so the record's "Married" row says the same.

**Kept through an import.** A journey or service record edited here (battles included) becomes `origin = 'site'`,
which the import leaves alone from then on, later research about it included. Removed journeys, service records,
pictures, offices and census lines are hidden, not deleted. A picture tag taken off stays as an unlisted row
(`position -1`, `tagged_by`). A research picture re-captioned or re-dated here is `origin = 'site'` and keeps
caption and year. An edited battle is `origin = 'site'`, so neither the import nor the conflicts seed writes it.

**Likely duplicates.** `ProfileEdit.duplicates: [{keys, why}]`, worked out from the entries, nothing stored;
`keys[0]` is the one the others already tell, and removing an entry resolves it. Flagged: the same home, work or
event in equal or overlapping years; the same journey twice (same ends; same year or one undated); and a plain
move (relocation, migration, other; no vessel, no stops) that a chain of dated moves covers, or, undated, that
dated homes or moves tell at both ends in that order. When unsure, nothing is flagged.

**A picture added from the page.** Upload as ever (`POST /api/uploads`, then the `PUT`), then
`picture-add {uploadId, caption?, date?, place?, people?, page?, credit?, asPortrait?}` (`people`: who else is
in it; `page`, `credit`: where it was found and whose it is). The upload is checked and re-encoded as every
picture is (JPEG, PNG or TIFF; all metadata dropped) and the person is tagged. An assistant names the file by its
web address instead ("Files an assistant names by their web address"). A waiting one in a review has `after: {mediaId,
url, w, h, caption, date, place, people?: PersonBrief[], credit?, page?, asPortrait?}`. An administrator's is on the site
at once (`200`), and so is a member's by hand on their own page and that of anybody without an account. Another waits (`202`), opened by nobody but
its sender, whoever is asked and administrators; kept, it is tagged and, when asked, the portrait; turned down or withdrawn, its
files are deleted. Under `approve-first`, `asPortrait` is the person's own or an administrator's to ask (400 otherwise).
`lists.pictures: {canAdd, onChange, asPortrait}`.

### `GET /api/people/{id}` adds

`about: {text, by: PersonBrief | null, own: boolean} | null` (null when empty or hidden: About can be
hidden as the field `about`), `fieldSources: {born?: number[], name?: number[], sex?: number[], …}` and `lifeStory` (what the narrative points at).
A field's citations are not in `person.src`. `person.narrative` is the life story ("Life story in one document").

### "My story"

Its routes keep their shapes. Its homes and events are now written through `planLifeEvent`, so each
add, change and removal is a change-log entry (table `event`, `detail.type = 'life'`). A home added on
the profile is the same kind of row (origin `self`, `review: 'approved'`), so My story lists it too.

### The import and what was changed on the site

The import (`db/importer.ts`, `db/people-writer.ts`) no longer undoes work done on the site when the
research changes a person:

- **Fields.** Every writer but the import marks the fields it changes in `person.site_fields`, with the
  value before (the administrator's editors, approved suggestions, undo, tag requests and profile changes
  alike). The import takes each marked field from the database and the rest from the workspace; it still
  stores the workspace's hash. Where the research now says something different both from the value the
  site replaced and from the site's value, it records the research's value as a rival
  (`alternate_fact`, origin `import-kept`, id `alt-import-<person>-<field>`), so both show.
  A change that puts the earlier value back (an undo) removes the mark.
- **Links and partnerships** made or changed on the site carry `origin = 'site'`; the import leaves them
  alone. No writer rewrites or deletes from a person record a row the record cannot express: a `foster`
  link, a link or partnership graded `rejected`. A rejected partnership is no longer a spouse.
- **Citations** of sources the site made (no import hash) are never deleted by the import; citations of
  a field (`citation.field`) by no writer of the record. A person's citation keeps its row (and note) while
  it cites the same source.
- **Report.** `ImportReport.siteKept = {people, fields, links, partnerships, citations, alternates}`,
  printed by `scripts/import-workspace.ts`, and an `admin-notice` of type `import-kept` with the counts.

## Names in parts

Every person has a name in parts, so it can be edited as first name, middle names and surname, so that surnames
connect people, and so that a page can say both names of someone whose name changed. The display name stays the
record's; the parts are read from it by one pure parser (`services/api/src/core/name-parts.ts`, used by the API,
the import and the data build).

**The parts.** `given` (the first name), `middle` (the middle name or names in use now), `surname`, `suffix`
(Jr., Sr., II–V, Esq.; an epithet such as "the younger" or "of Harwell"), `nickname` (quoted or bracketed).
Surname particles stay with the surname ("van der Berg", "de la Cruz", "Mac Donald"). A title ("Capt.", "Mrs.")
is no part and is kept when the name is put together again. For the name at birth: `birthSurname`, and
`birthMiddle`, the middle name or names then. There is no first name at birth: a whole other name is one of the
"other names" (`name-add`, kind birth). A birth surname is only recorded by a person or an administrator. A
single word is a first name (a surname after a title); a placeholder ("Unknown", "Not yet found", "Daughter of
…") has no parts; "Sarah Unknown" has no surname.

**First and middle names in a name nobody has split** (`splitGiven`). The first word is the first name; the
other words before the surname are middle names, initials included ("Abel J. Rowan": J.). Kept together as
the first name: a particle and the word after it ("La Verne", "De Witt", "St. Clair"; not "Van" or "Mac", which
are first names too), a child nobody named ("Infant Son", "Baby Girl") and two readings of one name ("Ann or
Anna"). Nicknames, titles and suffixes are taken out before, and particles before the surname are the
surname's. A first name of two words ("Mary Ann") cannot be told from a first and a middle name: whoever knows
sets it. No word is lost or moved: the two together are the words before the surname, so no display name changes.

**A surname at birth inside the name** ("Mary Ann Sedge Rowan", born Sedge, recorded or read from a parent as
below) is one of the middle names in use now: `middle` "Ann Sedge". Where the middle names end with it, those
before it are the middle names at birth: `birthMiddle` "Ann". Nothing else is supposed: for "Mary Ann Rowan",
born Sedge, whether Ann was a middle name at birth is not said, and `birthMiddle` is empty until someone sets it.

**The name at birth** (`nameAtBirth`, "Mary Ann Sedge") is the first name, `birthMiddle` and the surname at
birth. It is served where it differs from the name in use now and is known whole: `birthMiddle` was set, or the
name says it as above, or there is no middle name now. Otherwise a page has `surnameAtBirth` alone.

**Storage** (`009_name_parts.sql` adds `person.nickname`, `017_middle_names.sql` `person.middle_names` and
`person.birth_middle_names`; `given_names`, `surname`, `name_suffix` and `birth_surname` are there since 001). A
part is what the display name says unless it was set on the site: then `site_fields` holds the mark
`part.<name>` (`given`, `middle`, `surname`, `suffix`, `nickname`, `birthMiddle`) and the column counts.
Unmarked, `given_names` is a copy of all the given names and the columns of middle names are null, so rows from
before 017 are as they should be. A first name set on the site stands as typed, "Nora Jane" too: it is never
split, and no middle name is read beside it. The API reads parts that way, so nothing has to be backfilled after
the migration. The import writes the columns of everyone (`ImportReport.namePartsFilled` counts the rows it
filled beside the people it created or updated) and never overwrites a marked part; given names and surname
typed in the administrator's editor before the marks existed are found in the change log and marked. The parts
are not fields of the person record, and the import ignores `surname` and `surnameAtBirth` in the built
`people.json`.

**A surname at birth read from a parent** (never stored). For someone with no recorded birth surname: where a
birth parent's surname (father first, then mother; their recorded birth surname or their surname) stands as
whole words inside the person's own name before the final surname ("First Maiden Married", a parent being "…
Maiden"), it is their surname at birth. `surnameAtBirth` and `birthSurname` carry it with `birthSurnameDerived:
true`, `/api/surnames` counts it and search matches it. Nothing is read where the name does not hold the
parent's surname. Nor: for a man (there it is a middle name); where the final surname is a parent's own (born
with it); from step, adoptive, foster or possible parents, or a link graded lead, alternative or rejected; for
or from a person who is a lead or rejected; where the parents are hidden; where the site has set the first name,
the middle names at birth or the surname to hold the word (the way to say the reading is wrong). A recorded
birth surname always wins. In `GET /api/people/{id}/profile`, `header.birthSurname` stays `value: null`,
editable, with `derived: "<surname>"`; saving a value records it. The data build derives the same into
`people.json`.

**Served.**
- `GET /api/index` (and every light person record): `surname`, `suffix`, `birthSurname` (only where it
  differs from the surname) and `surnameAtBirth` (the birth surname where recorded, otherwise the
  surname; ready to show). Each is absent when empty: a person with no surname has no `surnameAtBirth`.
- `GET /api/people/{id}`: `person` has those and `given`, `middle`, `nickname`, `birthMiddle`, `nameAtBirth`;
  `middleDerived: true` and `birthMiddleDerived: true` where the part is read from the name, not set.
- The built `people.json` (static site): `surname` and `surnameAtBirth`, read from the name (the build
  knows no birth surnames).
- `GET /api/surnames` (the index's access rule) → `[{surname, count}]`: current and birth surnames, each
  person once per surname, spellings differing in case or accents together, most first.
- Search (`/api/search`, and `q` of the light record) finds a person by either surname and
  by a middle name, now or at birth.

**Editing** (`POST /api/people/{id}/profile/changes`, `op: 'fields'`): `given` and `middle` (≤ 120 each),
`surname` (≤ 100), `suffix` (≤ 40), `nickname` (≤ 80), `birthMiddle` (≤ 120), plain text, `null` or `''`
empties; `was.<part>` is the value the page showed. `name` and `birthSurname` are unchanged.
- Parts without `name`: the display name is put together from the parts as they then are (title, first
  and middle names, "nickname", birth surname where the name held it, surname, suffix), at most 200 characters and
  never empty (`400 invalid_change`). Where that reads the same as before, the name is left as written.
- `name` alone: every part is read again from the new name (parts set on the site before are dropped).
  Parts sent with a `name` are kept as sent.
- `middle` holds the surname at birth where that is a middle name now: left out of a new `middle`, it leaves
  the display name. A `given` sent alone that ends with the present middle names has taken them over ("Mary" to
  "Mary Ann", beside "Ann"): they are not said twice.
- `birthMiddle` is no part of the display name and follows the rule of `birthSurname`: setting it where none was
  set is new information (sources required), changing or emptying one that was set waits. Middle names at birth
  that the page shows stay, set, when a change of the name in use now would stop it saying them ("Mary Ann Sedge
  Rowan" to "Mary Sedge Rowan" is still born "Mary Ann Sedge").
- A change written before first and middle names were told apart (its `was.given` holds both) is read as a change
  of both.
- The rules are those of `name`: a member's change to any part (an empty one too: it changes the name shown)
  waits as a change of the name does, and the parts of one save, with its `birthSurname` and `birthMiddle`, wait
  together; an administrator's applies at once. A `birthSurname` sent alone follows its own rule and the parts
  not set on the site are read with it. One waiting change per sender covers the name and its parts (`409
  already_pending`). A change of parts is a change of `field:name` too (`keys`, `waiting`, `attribution`);
  sources are invited, as for the name, and cited on `name`.
- Change log: the record's entry (table `person`) when the display name changes, and the parts as table
  `person-names` (`{given_names, middle_names, surname, name_suffix, nickname, birth_middle_names, part_marks}`,
  as the page read them), which an administrator can undo.
- `GET /api/people/{id}/profile`: `header.given`, `.middle`, `.surname`, `.suffix`, `.nickname`, `.birthMiddle`
  (`Field<string | null>`, with `reading: 'set' | 'derived'`), `header.nameAtBirth` (`string | null`), and the
  facts "First name", "Middle names", "Surname", "Suffix", "Nickname", "Middle names at birth" after "Name".
- `ProfileChangeItem`: the summary reads "Name: Abel James Alder (first name: Abel; middle names: James;
  surname: Alder)", or "Middle names at birth: Ann"; `before` and `after` hold the parts and, when `name` was
  not sent, the display name.

## Share links

A member can send a relative a link to a person, a story or a place to visit, and the message shows a proper
preview of it. The site stays private: the preview is the only thing the link gives away, and only for a while.

**What a shared link reveals, and for how long.** For **4 hours** after it is made, anyone who holds the link
can see three things without signing in: a title (for a person their name and years; for a story or a place its
name), one line of at most 200 characters, and one picture. This is the same for everyone in the record, the
living and children included (the family's decision, 26 Dec 2026), and it is exactly what the member is shown
before sending it. After the 4 hours, or as soon as the member or an administrator stops the preview, the link
shows what the site's own address shows anyone, and nobody can tell from it what it was for, or that it was ever a
link at all. Opening the page itself always takes a family sign-in; for a member the link goes on working for as
long as the page exists. Two things to know: a messaging app keeps the preview it has already drawn, in the
messages already sent, and stopping does not reach those; and within the 4 hours the preview can be seen by
whoever the link is passed on to.

Server: `core/shares.ts` (the rules; `PREVIEW_HOURS` is the one place the time is set), `routes/shares.ts`,
`core/share-tags.ts`. Table `fh.share_link` (migration `015_share_links.sql`). Tests: `test/shares.test.ts`,
`infra/lib/site.test.ts`, `infra/lib/api.test.ts`.

### What the preview says

| Kind | Title | Line | Picture |
|---|---|---|---|
| `person` | name (years as the page shows them), `Abel Rowan (1915 – 1955)`, `Clara Linden (1984 – now)` | the summary line of the life story | the whole picture the portrait was cut from, else the portrait |
| `story` | title | the line beneath the title (`dek`) | the cover (`hero`) |
| `place` | name | where it is, as on its card, and the first sentence of `what` | its picture |

- With no line of its own, any kind says "On the <short name> family site" (the record's `shortName`, else the
  deployment's; with neither, "On the family site"). With no picture of its own, any kind has a card of words alone.
- The picture is shown on **a card** ("The card", below), which carries the same title and line.
- The words are plain: no tags, no marks (emphasis, links, people, source marks), no web addresses, one line, cut
  at a word. They are escaped where they are written into the page (`headTags`).
- Everything is read from the record as the family sees it at that moment, so nothing hidden, nothing that waits
  for review and no picture the family cannot see yet is ever shown. The version of the record is checked anew
  for each preview, not every 10 seconds as elsewhere.

### The card

1200×630, JPEG, at most 300 kB, drawn by the image function (`core/share-card.ts`) on the background of the site's
own card: the oak photograph under its veil. Most people see it about 300 pixels wide, so nothing on it is small.

- **On the left the words**: the site's name (as the page header has it, else its title), the title in the face of
  the site's headings, the gold rule, and the preview's line. The title takes at most three lines, smaller when it
  is long (92 to 44 pixels), a person's years kept together; the line at most four. What does not fit ends in an
  ellipsis after a whole word; only a word wider than the column is broken.
- **On the right the picture**, whole and never cropped, on a border of paper with a soft shadow: at most 500×480,
  a square 440, a small one enlarged at most 1.5 times.
- **Without a picture** the words take the card, larger. A picture the family cannot see (hidden, or waiting for
  review) makes the same card to the byte as none at all.
- **The type** is two fonts in the repository, `services/api/assets/card/fonts`: IM Fell English for titles and
  Source Serif 4 for the rest, the site's own faces, each under the SIL Open Font License with its text beside it.
  The letters are read from the files and drawn as shapes (`core/font-outline.ts`), not as SVG text: that would
  need fonts installed on the machine, and Lambda has none. Latin, Greek and Cyrillic are covered; a character
  neither font has is left out, and a title in another script altogether is left off the card (it is still in the
  message, from `og:title`).
- **The files** (the fonts, and the photograph at the size of a card) are deployed beside the function's bundle, in
  `card/` (`assets` in `infra/lib/service-function.ts`); nothing is fetched. A starting instance logs `card_files`:
  the file names, how many characters each font has, and `words`, false when a font could not be read. Cards are then
  the picture alone in the middle; one that would have neither fails, and the site's own card is shown. `preview_made`
  logs how many `lines` of text were drawn, never the words.

`scripts/share-card.ts` makes the site's own two cards from the same files (`core/card-art.ts`), so all of them match
on every machine. `services/api/assets/card/oaks.jpg` is `web/img/oaks.jpg` cut to 1200×630: make it anew when that
picture changes.

### Without a sign-in

- `GET /s/<token>` → always `200`, a small HTML page: `<title>` and the Open Graph and Twitter tags, a meta refresh
  and a link to `/shared/<token>` (a page of the app, which asks for a sign-in). No script, no style.
- `GET /s/<token>/image` → while the preview is open: `200 image/jpeg`, the card, without metadata. Otherwise (and
  when the card cannot be made) `302` to the site's card,
  `/dist/share-card.png` (`404` in a deployment without a card).
- Headers on both: `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`,
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none';
  base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. No cookie or header of the request is looked at.
- `HEAD` answers as `GET` without the body; other methods `405`, other paths under `/s/` `404`, before anything is
  looked up.

**A link that shows nothing has one answer.** Unknown, over, stopped, its target hidden or gone, its maker's
account disabled or removed: the status, the headers and the body are the same to the byte, but for the token,
which is repeated from the request in the link to `/shared/<token>` whether it is known or not. (A word that does
not have a token's shape is not repeated: the page leads to `/shared/unknown`.) The words are the site's own: the
deployment writes the tags of its sign-in page and the API writes these with the same functions (`siteTags`,
`headTags` in `core/share-tags.ts`) from the same configuration, which the function is given as `SITE_TITLE`,
`SITE_TAGLINE` and `SHARE_CARD` (`1` when the deployment has the card).

### Routes for members (signed in, identity settled)

The browser session only: a bearer token gets `401`, and there is no MCP tool.

- `POST /api/shares` `{kind: "person"|"story"|"place", id}` → `201 {id, url, previewUntil, preview: {title,
  description, image}}`. `url` holds the token, given this once; `image: false` means a card of words alone. `400
  bad_request`, `404 not_found` (not in the record), `429 too_many_shares` (more than 30 in a day, UTC, for an
  account). Each call makes a new link; earlier ones go on working.
- `POST /api/shares/{id}/stop` → `{id, previewUntil}`: ends the preview now. The maker or an administrator; for
  anyone else `404 not_found`, as for a link that does not exist. Stopping one that is over changes nothing and
  answers when it ended.
- `GET /api/shares` → `[{id, kind, targetId, title, created, previewUntil}]`: the member's own links whose preview
  is open, newest first (never a token).
- `GET /api/shares/<token>` → `{kind, id, path}`: where the link leads, open preview or not. `404 not_found` for an
  unknown token and for a target that is hidden or gone.

### What is kept, and what is not

The token is 32 random bytes; only its SHA-256 is stored, and a link is looked up by that alone. Making and
stopping are in the audit trail (`share-created`, `share-stopped`; `kind: "share"`, `target` the link's id,
`detail {kind, id}` what it was for). Log lines carry the route's pattern (`/s/:token`) and the kind, never a
token, a title or an id. API Gateway's access log keeps no path for the same reason.

CloudFront sends `/s/*` to the API uncached, with a response-headers policy of its own (`ShareHeaders`), because the
site's policy replaces the headers the API sends. `/robots.txt` allows `/s/`, for the apps that ask before they
draw a preview; the pages themselves say noindex. The card is made by the image function when it is asked for and
stored nowhere: `{kind: "preview", sourceKey: "media/<name>.jpg" | null, words?: {site, title, description}}` →
`{bytes, lines, data}` (`data` base64; `PreviewJob` in `src/ports.ts`).

## Still planned

- Notifications to administrators by email (today they are notices on the admin pages).
- Purging the nightly exports as part of a removal for good (today they age out after 35 days).
- Larger scans (the upload cap is 15 MB), and a derived JPEG for viewing a TIFF or PDF page.
- Coordinates for places beyond those the battles seed and a journeys file give, and editing places.
- Serving a picture's `transcription` (the column is ready; no route returns it yet). What the import
  records about each source (`access`, `readAs`, `repository`) is in `GET /api/sources/{n}`; nothing in
  the workspace names repositories yet, so `repository` is null.
- Enforcing `visibility` (the mark and the one function that reads it are there; it lets everything
  through).
- MCP read tools for conflicts, battles and the enslaved records (the routes exist; the `records` of
  `update_person` are the only tool for them).
- Dates for the homes the research lists without one (until then `/api/times` falls back to the birthplace).
- Editing or hiding a chapter, a service record, a place to visit or a shared-timeline event from the
  admin pages; undo for chapter and tag changes (they are in the change log, not yet in "undo").
- Passkeys.
- Edit profile, phases 2 to 4: other people's pages with the subject's or an administrator's approval,
  died and buried, moves, scans and pictures as sources, family connections, the subject's inbox and
  emails, and folding My story and Suggest a change into it.
