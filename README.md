# Family history

A private website for one family's history, and the tools that build it from research files.

Relatives sign in and can browse the tree, read the stories written about each branch, see every
source behind every statement (with a saved copy of each one), look at a map of where people
were born, find who served in which war and which graves and buildings can be visited, and send
corrections and scans back. An administrator reviews everything before it joins the record.
An MCP server lets a relative's own AI assistant read the same record under the same rules.

Everything is TypeScript: the browser app, the Lambda, the infrastructure, the data build and the
operator scripts. There is no JavaScript, Python or shell script in the repository, and the check
below keeps it that way.

Nothing about any real family is in this repository. The code is generic; the family lives in a
separate, git-ignored workspace and one config file. An invented family in `sample/` stands in
for it in the tests, the local server and the screenshots.

> **Licence: MIT.** See [LICENSE](LICENSE). The code, the invented sample family in `sample/`, the
> public reference data in `db/seed/` and the home-page image `web/img/oaks.jpg` (a generated image,
> made with Muse by the project's author) are all covered by it. No family's own records are in
> this repository. The two fonts in `services/api/assets/card/fonts`, which the link-preview cards are
> drawn with (IM Fell English by Igino Marini, Source Serif 4 by Adobe), are not: they are under the
> SIL Open Font License 1.1, whose text is beside each.

## What is here

```
web/                 the browser app: HTML, CSS and strict TypeScript (web/src), bundled by esbuild into ES modules
                     (web/dist, git-ignored). One codebase, two modes: "static" (data files beside the page) and
                     "api" (everything through /api, behind a login)
services/api/        the AWS Lambda (TypeScript): site API, sign-in with two-factor, suggestions, admin, MCP, OAuth.
                     `npm run dev` runs the same code locally with in-memory stand-ins for AWS
infra/               AWS CDK app (TypeScript): one stack
tools/               the data build (TypeScript, run with tsx): merges a workspace's research files into the JSON
                     snapshot the site reads; photographs with sharp; the archive of saved sources
sample/              an invented family in the workspace shape
scripts/             deploy, db-migrate, import-workspace, publish-data (pictures), sync-archive, create-account,
                     db-bootstrap-admin, make-admin, db-seed, db-export, check-public
docs/                spec.md (the contract between the parts), deploy.md (first deploy and operations), mcp.md
.github/workflows/   ci.yml: check-public, typecheck, tests, web build, offline cdk synth with cdk-nag (no deploy)
```

### Architecture in brief

- **Browser → CloudFront.** Static files come from a private S3 bucket; `/api/*`, `/mcp` and the
  OAuth endpoints go to an HTTP API in front of one Lambda. There is no server to keep running.
- **Sign-in** is Amazon Cognito behind the Lambda (the browser never talks to Cognito): invite
  only, with a second factor for everyone, and session cookies that are `HttpOnly`.
- **The record** is a SQL database (Aurora DSQL in AWS, PGlite in the local dev server): people,
  family links, sources and their scans, pictures, accounts, invites, suggestions and a change log
  with undo. `tools/build.ts` builds a workspace's research into JSON and
  `scripts/import-workspace.ts` loads that into the database; changes approved on the site are real
  row changes.
- **Pictures, saved copies of sources and uploaded scans** are never public: the Lambda hands out
  short-lived signed links to signed-in people.

`docs/spec.md` has all of it in detail.

## Run it locally with the sample family

Requires Node.js 26 or newer. No AWS account is needed.

```sh
npm install
npm run dev          # builds the browser app (web/dist, with its development aids), then http://localhost:8787   (PORT=8791 npm run dev for another port)
```

The first run builds `sample/` (a few seconds), then serves the whole app in api mode with
in-memory implementations of Cognito, DynamoDB and S3 and an in-process PostgreSQL database
filled by the real import. It prints a seeded administrator login and
an invite at start; emailed codes are printed to the terminal instead of being sent.

To see the static mode (no login, data beside the page):

```sh
npx tsx tools/rebuild.ts sample          # builds sample/site (the data, then the browser app from web/src)
npx http-server sample/site -p 8900      # or any static file server
```

To try the site with a large record, make an invented family of any size (100 to 50,000 people) in the same
workspace shape. The same `--seed` gives the same bytes; `--out` must be outside the repository or git-ignored
(default: a folder under the system temp directory).

```sh
npx tsx scripts/invent-tree.ts --people 20000 --seed 1 --out /tmp/invented
npx tsx tools/rebuild.ts /tmp/invented
FH_WORKSPACE=/tmp/invented FH_DEV_ADMIN_IS=root-father FH_DEV_INVITE_FOR=root-grandmother npm run dev
```

Checks:

```sh
npm run typecheck                        # tools, scripts, web, then the two workspaces
npm run test:tools                       # the data build (node:test through tsx)
npm run typecheck && npm test            # the API
cd infra && CI=true npx cdk synth --quiet -c nag=true   # offline synth with cdk-nag; no AWS credentials
```

## Import your own tree

A **workspace** is a folder of research files; `sample/` shows every part of the shape.

```
<workspace>/
  research/_baseline/people.json     the tree you start from: [{id, name, years, parents, spouse, loc, branch, …}]
  research/_baseline/sources.json    its sources: [null, [title, what it says, url], …] (a source's number is its index)
  research/<branch>/findings.json    what research has added or corrected for one branch, with its sources
  research/_supplements/*.json       cross-branch additions: military service, places to see, pictures
  research/_actions.json             things only a person can do (order a certificate, ask a relative)
  research/_walls/*.json             a file for every end of line: what was searched, what was not
  research/_source-numbers.json      written by the build: the number each source has for good. Keep it with the
                                     research (docs/spec.md "Source numbers")
  stories/*.json                     the chapters
  photos/                            original pictures (tools/photos.ts turns them into site images)
  archive/                           a saved copy of every cited source (tools/archive.ts)
```

A path written in one of these files (a picture's `file` or `src`) has to stay inside the workspace:
`../`, an absolute path elsewhere and a link that leads out are refused. That includes a folder of
the workspace that is itself a link to somewhere else; keep the files in the workspace.

`tools/archive.ts`, `tools/archive-fallback.ts` and `tools/linkcheck.ts` fetch the addresses your
sources cite. They refuse an address on your own machine or network, a redirect to one included.
The browser pass of `archive-fallback.ts` checks only the first address: Chrome then follows
redirects and loads what a page asks for by itself (`--no-browser` leaves it out).

1. Make the workspace. The default private place is `family-history/` at the repo root, which
   git ignores entirely; anywhere else works with `--workspace <dir>` or `FH_WORKSPACE`.
2. Copy `family.config.example.json` to `family.config.json` (git-ignored) and describe your family:

   | Field | What it is |
   |---|---|
   | `title` | The site's title |
   | `shortName` | The one name the header and home page show, for example one surname (optional) |
   | `rootIds`, `rootNames` | The people the tree is drawn for (usually the youngest generation) and what to call them |
   | `rootParents` | `{father, mother}`: the two sides of the tree |
   | `branches` | `[{id, label, side}]`: the research branches; `side` is `p` (father's) or `m` (mother's) |
   | `defaultBranch`, `branchOf` | Where a person goes when nothing else says; fixed assignments by person id |
   | `living`, `minors` | Person ids shown as living, and as children |
   | `firstTree` | How the branch names of your baseline tree map to sides and branches |
   | `names` | Extra first names to tell sex by, beyond the common ones built in |
   | `home.states` | US states that count as "near home" in Places to see |
   | `places` | Your own villages for the gazetteer (`towns`, `bareTowns`, `specialTowns`) |
   | `basePhotos` | Pictures that came with the baseline tree |
   | `publicCheck.allow` | See "Before you push" |

3. Put your tree into `research/_baseline/`: the two JSON files, written by a small importer of your
   own from whatever form your tree is in. An importer reads the other file as data and never runs
   it: a web page's script run on your machine can do whatever you can, your AWS sign-in included.
4. Build and look:

   ```sh
   npm run rebuild                  # or: npx tsx tools/build.ts  (data only)
   npm run dev                      # serves your workspace when ./family-history exists
   ```

## Deploy to your own AWS account and domain

You need an AWS account, a domain in a Route 53 public hosted zone in that account, and the AWS
CLI signed in. `docs/deploy.md` is the step-by-step guide; in outline:

```sh
cp infra/config.example.json infra/config.json    # account, region, domain, hosted zone (no email address of anyone's)
npm run deploy                                    # checks the account, builds, shows the diff, asks, deploys
npx tsx scripts/db-migrate.ts                       # creates the database schema and loads the generic seeds
npx tsx scripts/import-workspace.ts                 # loads the family record into the database
npx tsx scripts/publish-data.ts                     # uploads the pictures
npx tsx scripts/sync-archive.ts                     # uploads the saved copies of sources
npx tsx scripts/create-account.ts you@example.com --admin --person <your person id>   # the first administrator
```

**The first administrator** is made in the Cognito user pool, by you, with your AWS access: with
the command above or in the Cognito console (create the user, add it to the `admins` group). No
email address goes into the configuration, the stack or the repository. Everyone after that joins
with an invite an administrator makes on the site for one named person (single use, 30 days at
most), or with an account an administrator creates the same way; everyone signs in with a second
factor.

`infra/config.json` is git-ignored. Sending email (confirmation, password reset, sign-in codes)
needs Amazon SES production access for your domain, which AWS grants by hand: `docs/deploy.md`
says what to ask for and what works before it is granted.

## Before you push

If you keep a private family in this checkout, run the check before every push:

```sh
npx tsx scripts/check-public.ts
```

It looks at exactly the files git would commit and fails if any of them contains a person's
name, a surname, a person or branch id, or a town, county or burial ground from your private
record; your deployment's domain; an AWS account id; an email address outside the documentation
domains; a file under an ignored data path; anything shaped like a secret (AWS keys, private keys,
bearer tokens and JWTs, `.env`-style assignments, Cognito ids, ARNs with a real account id); or a
JavaScript, Python or shell file (`.js`, `.mjs`, `.cjs`, `.py`, `.sh`). Without a private record (a
fresh clone, CI) it still checks paths, account ids, email addresses, secrets and file types.

A surname or town that is also an ordinary word ("Page", "North") can be allowed by adding it to
`publicCheck.allow` in `family.config.json`. That file is private, so the list cannot give away
what it allows.

To make git run it for you:

```sh
printf '#!/bin/sh\nexec npm run --silent check-public\n' > .git/hooks/pre-push && chmod +x .git/hooks/pre-push
```

## Documents

- `docs/spec.md`: the contract between the parts (data shapes, every API route, security model).
- `docs/deploy.md`: first deploy, publishing data, becoming the first admin, inviting relatives, rolling back.
- `docs/mcp.md`: connecting an AI assistant, for relatives.
