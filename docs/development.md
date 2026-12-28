# Working on the code

Everything is TypeScript, run directly by [tsx](https://tsx.is/) and bundled by esbuild. You need [Node.js](https://nodejs.org/) 26 or
newer, and no AWS account.

```sh
npm ci
npm run dev                 # an invented family, at http://localhost:8787 (another port: PORT=8791 npm run dev)
npm run dev:empty           # the site on its first day, with nobody in it
```

Both keep everything in memory: it is gone when you stop the server, and neither is for a real family. The terminal prints the login, and the
codes that would be emailed (`[local] sign-in code for …`). The password of `dev:empty` is a temporary one, as on a new site: choose your
own, type in the code, and start a tree.

## Where things are

```
web/            the browser app (web/src), one codebase for the site and for the read-only build
services/api/   the API: one AWS Lambda for the site, sign-in, the assistants' server and OAuth. `npm run serve` runs the
                same code as a site on your own machine (src/disk/); `npm run dev` runs it for developers, with everything
                in memory (src/memory/) and an invented family
infra/          the AWS CDK app: one stack
db/             the schema (one file for each migration) and the general history every site starts with
scripts/        deploy, migrate, accounts, exports, checks; local-*.ts: accounts, backups and moving in for a self-hosted site
tools/          the build for research files
sample/         the invented family
docs/           spec.md (the contract between the parts), first-run.md, deploy.md, self-hosting.md, database.md, mcp.md,
                research-files.md
```

## Tests and checks

```sh
npm run typecheck
npm run test:tools                                      # the tools, the scripts and the web app
npx tsx tools/build.ts --workspace sample               # once: some of the API's tests read it
npm test --workspace services/api
npm run test:disk --workspace services/api              # the same tests on what a self-hosted site keeps its data in
npx tsx scripts/check-public.ts                         # before every commit and every push
```

The infrastructure can be checked without an AWS account, as CI does: `cp infra/config.example.json infra/config.json` (when you have
none of your own), then `cd infra && CI=true npx cdk synth --quiet -c nag=true`.

## House rules

- **TypeScript only**: no JavaScript, Python or shell files.
- **Nothing real in the repository**: no person, family, place, domain, email address or account of anyone's. Examples use the invented
  family, `example.org` and the account `111111111111`. `scripts/check-public.ts` looks at what git would commit and fails otherwise;
  CI runs it too.
- **The spec changes with the code**: [spec.md](spec.md) is what the parts agree on.

## A large invented family

Of any size and always the same for the same seed, for trying things at scale:

```sh
npx tsx scripts/invent-tree.ts --people 20000 --seed 1 --out /tmp/invented
FH_WORKSPACE=/tmp/invented FH_DEV_ADMIN_IS=root-father FH_DEV_INVITE_FOR=root-grandmother npm run dev
```

## The read-only copy

A build with no sign-in and its data beside the pages, for a disk or a private server and not for the open web:
`npx tsx tools/rebuild.ts sample`, then serve `sample/site` with any file server.

## What the licence covers

[MIT](../LICENSE) covers the code, the invented family in `sample/`, the reference data in `db/seed/`, the screenshots, and the home-page
image `web/img/oaks.jpg` (a generated image, made with Muse by the project's author). The two fonts in `services/api/assets/card/fonts`,
which the link-preview cards are drawn with (IM Fell English by Igino Marini, Source Serif 4 by Adobe), are under the SIL Open Font
License 1.1, whose text is beside each.
