# Family history

A private website for your family's history, every branch of it: the tree, the stories, the places and the pictures, on your own address and
in your own AWS account or on a machine of your own, open only to the relatives you invite.

![A family's home page: a tree grown from their own ancestors, with the pages for people, places, stories and photographs around it](docs/screenshots/hero.png)

*Every person, place and picture in these screenshots is invented.*

<table>
  <tr>
    <td width="72%"><img src="docs/screenshots/home.png" alt="The home page: a tree in 3D whose limbs are the signed-in person's parents, grandparents and their parents, with the number of ancestors and generations found"><br><sub><b>Home.</b> The tree grows from whoever is signed in.</sub></td>
    <td width="28%"><img src="docs/screenshots/home-phone.png" alt="The same home page on a phone, with the tree and the bar of pages at the bottom"><br><sub>And on a phone.</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/tree-canopy.png" alt="The canopy: a fan chart of ancestors, the person at the centre and each generation a ring further out, coloured by side of the family"><br><sub><b>The canopy.</b> Every ancestor at once, generation by generation.</sub></td>
    <td width="50%"><img src="docs/screenshots/tree-pedigree.png" alt="The pedigree: a chart of parents and grandparents as cards joined by lines, with empty places for those not yet found"><br><sub><b>The pedigree.</b> The same line as cards, with the gaps still to fill.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/places-times.png" alt="Places and times: a globe showing where the family lived in a chosen year, above a timeline of family events and history"><br><sub><b>Places and times.</b> Where everyone was in any year, and what was happening around them.</sub></td>
    <td><img src="docs/screenshots/story.png" alt="A story with its cover picture, the text with small numbers that lead to its sources, and a card for a person it is about"><br><sub><b>Stories.</b> Written by relatives, with their sources, pictures and the people in them.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/photos.png" alt="A family photograph open in the viewer, with a box and a name on each face and the list of who is who beside it"><br><sub><b>Photos.</b> Portraits, groups, headstones, papers, and a name on every face.</sub></td>
    <td><img src="docs/screenshots/review.png" alt="The review page: a suggested change shown as before and after, with its sources and buttons to accept or decline each part"><br><sub><b>Review.</b> What a relative suggests, before and after, with where it comes from.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/assistant.png" alt="The account page's AI assistant tab: two assistants connected, each with where it sends you and its own switch, and the steps to connect another"><br><sub><b>Assistants.</b> A relative's own AI assistant can read the record and propose what it finds.</sub></td>
    <td><img src="docs/screenshots/dark.png" alt="The home page with its tree, in dark colours"><br><sub><b>Dark</b>, when your computer is.</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/person.png" alt="A person's page: portrait, dates, life story, a line of their life over time, sources, and their family at the side"><br><sub><b>A person.</b> Their life, their family, and the source behind each statement.</sub></td>
    <td width="25%"><img src="docs/screenshots/person-phone.png" alt="A person's page on a phone, with the folded family tree opened to show how they are related to you"><br><sub>On a phone: how you are related.</sub></td>
    <td width="25%"><img src="docs/screenshots/edit-phone.png" alt="Changing the date and place of a birth on a phone, in a dialog of its own"><br><sub>Fixing a fact, anywhere.</sub></td>
  </tr>
</table>

## What you can do with it

- See your own tree grow as you add parents, grandparents and children, and anyone else's from where they stand.
- Open a person and read their life: dates, homes, work, military service, journeys, pictures, and the life story.
- Turn a globe to any year and see where the family was.
- Write down a story as you would tell it, and tie it to the people and places in it.
- Add photographs and say who is in them.
- Correct something, and say how you know. Whoever looks after the site sees it as before and after, and decides.
- Send a relative a link to a person or a story, with a proper preview in the message.

## What is different about it

- **Private by default.** Every page is behind a sign-in with a second step. There is no sign-up: an administrator invites
  relatives. A link somebody shares shows a small preview for four hours, and opening the page still takes a sign-in.
- **Nothing changes unseen.** What a member adds or corrects waits for an administrator, or for the person it is about. Changes
  are kept in a log, and nearly all can be undone there.
- **Every statement can carry its sources**, down to a single date. The site keeps its own copy of the web pages that are
  cited, so that a source is still there when its page is gone.
- **Relatives can bring their own AI assistant.** It connects through a standard connector (MCP), sees what that relative may
  see, and proposes under the same rules; people decide.
- **As tangled as real families are.** One site holds one shared record, and it takes whatever a family history holds: the
  families of everyone who married in, second marriages, step-families and adoptions, branches that never meet, even a
  family with no tie to yours at all. Each person who signs in sees it from where they stand: their own tree, their own
  father's side and mother's side, how everyone is related to them, or that they are not.
- **It is yours.** It runs in your own AWS account, on your domain, with no server to look after, for a few dollars
  a month; or [on your own machine](#run-it-on-your-own-machine-instead), with no AWS at all.

What it is not: separate private rooms on one site (everyone you invite can read the whole record, so two groups that should
not see each other's need a site each); or a site for a hundred thousand people (it is comfortable up to tens of
thousands). For a small copy to keep offline there is a build that is
read only, with no sign-in ([development](#development)).

## Try it in five minutes

You need [Node.js](https://nodejs.org/) 26 or newer, and no AWS account. In a copy of this repository:

```sh
npm ci
npm run dev
```

It builds the site and an invented family, and serves both at <http://localhost:8787> (another port: `PORT=8791 npm run dev`).
The terminal prints the address, a login and an invite:

1. Open the address and sign in with the email address and the password on the line `admin login`.
2. The site asks for a code. A real one would be emailed; here the terminal prints it: `[local] sign-in code for …`.
3. You are Owen Rowan, administrator of a family that never was. Look around, change something, invite someone. It is all in
   memory, and gone when you stop the server: this is for looking and for developing, never for a real family. (The way to run a
   real site without AWS is [below](#run-it-on-your-own-machine-instead).)

To see what your own site looks like on its first day, with nobody in it:

```sh
npm run dev:empty
```

Its password is a temporary one, as on a new site: choose your own, type in the code the terminal
prints, and **start your family tree**.

## Set up your own

On AWS, which is what the site was made for: nothing to keep running, and backups, HTTPS and mail are taken care of. (Without AWS: [on your
own machine](#run-it-on-your-own-machine-instead).) You start with nothing but yourself. You need:

- an AWS account, and the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) signed in to it
  under a named profile;
- **a domain** (required: the site cannot run on an address of Amazon's), with its hosted zone in Route 53. You can register one there,
  move the DNS of one you have, or hand over a single name such as `family.example.org`;
- Node.js 26 or newer.

**[docs/first-run.md](docs/first-run.md) walks through all of it**, with the AWS console step by step. In short:

```sh
npm ci
cp infra/config.example.json infra/config.json          # then fill it in: the table below
cd infra && npx cdk bootstrap "aws://<account id>/us-east-1" --profile <your profile> && cd ..      # once for the account
npm run deploy                                          # checks the domain first, shows what it will make, and asks
npx tsx scripts/db-migrate.ts                           # makes the tables
npx tsx scripts/create-account.ts you@example.org --admin
```

The last command makes you the first administrator, and AWS emails you a temporary password
([the same in the AWS console](docs/first-run.md#or-in-the-aws-console)). Then:

1. Sign in at `https://<your domain>/login`, choose your password, and scan the code with an authenticator app (or, once the site's mail
   goes out from your domain, type in the code it emails you and say whether you want an app or codes by email from then on).
2. The tree is empty and asks for you: **add yourself**. Home then shows what to do next: your parents, your partner and
   children, your own story.
3. Invite relatives under **Admin → Invites**. Each is invited as one person in the tree, so add them first. With `emailViaSes` on
   the site emails the invitation, and they are in after a password and one code; without it you copy a link and send it.

### The settings

`infra/config.json` is ignored by git. The first six are what a new site needs; leave the rest as they are.

| Field | What it is |
| --- | --- |
| `awsProfile` | The AWS CLI profile to deploy with. It is never taken from the environment |
| `account` | Your 12-digit AWS account id. A profile of another account is refused |
| `region` | `us-east-1`, the only one that works: the certificate of the site has to be there |
| `domainName` | The site's address, such as `family.example.org` |
| `hostedZoneName` | The Route 53 hosted zone it is in: the same name, or the one above (`example.org`) |
| `siteTitle` | What the site is called |
| `siteShortName` | A shorter name for the page header, at most 40 characters |
| `siteTagline` | One line for the card that messages show for a link to the site |
| `siteCredit` | One line at the foot of the pages, once signed in |
| `emailFrom` | The address the site's mail comes from. Empty: `no-reply@<domainName>` |
| `emailViaSes` | `false` at first: Cognito sends the registration codes, the second step is an authenticator app, and you pass invite links on yourself. `true` once Amazon SES has verified the domain and granted production access: all mail then comes from your domain, everyone proves their mailbox with an emailed code and then chooses between codes by email and an app, and the site sends invitations ([how](docs/first-run.md#email)) |
| `webFirewall` | `true`: a web firewall limits how many requests one address may make, so that one stranger cannot keep the family out. **About $7 a month**, most of what a small site costs. `false`: no such cost and no such limit |
| `apiMaxConcurrency` | A cap on how many requests are worked on at once, and so on what a flood can cost: 10 to 1000. Leave it `null` until you have read your account's own limit, or the deploy fails ([what to choose](docs/deploy.md#the-firewall)) |
| `dbRecoveryDays` | How many days back the database can be restored to any moment, 0 to 35. The backup is billed |
| `budgetUsd` | A monthly budget for the whole AWS account that warns, and stops nothing |
| `alertEmail` | Who is told when the budget is passed, something fails or an email comes back. Empty: nobody |
| `selfContributions` | `approve-first`: what members add about themselves is shown to the others once approved. `publish-then-review`: at once, except pictures |
| `offline` | `false`. `true` is for tests without AWS |

### What it costs

An estimate for a small family (up to about 200,000 requests a month), from Amazon's public prices for us-east-1 as read on
December 27th, 2026. They change: look at the pages linked here before you rely on them.

| | A month |
| --- | --- |
| [Web firewall](https://aws.amazon.com/waf/pricing/) (`webFirewall: false` leaves it out) | about $7.10 (about $7.40 from February 1st, 2027) |
| [Route 53](https://aws.amazon.com/route53/pricing/), the hosted zone | $0.50 |
| [Database](https://aws.amazon.com/rds/aurora/dsql/pricing/) (Aurora DSQL) | the first 100,000 units of work and 1 GB are free every month; its backups are billed by size |
| [Sign-in](https://aws.amazon.com/cognito/pricing/) (Cognito) | free up to 10,000 people a month |
| CloudFront, API Gateway, Lambda, S3, email | paid by use, which for a family's site is small; pictures and saved pages are billed by the gigabyte |

The domain itself is paid by the year and depends on its ending. What a flood of requests could cost, and how to cap it, is in
[docs/deploy.md](docs/deploy.md#the-firewall).

### If you already keep research files

Optional, and not needed for anything above. If your research is in files already (people, sources, photographs, saved
pages), three scripts can load it: `import-workspace.ts`, `publish-data.ts` and `sync-archive.ts`. The shape of the folder and
the build are in [docs/research-files.md](docs/research-files.md).

## Run it on your own machine instead

The same site as one program on a home server, a small rented machine or a NAS: no AWS, no containers, only Node.js 26. Everything it
keeps is in one folder.

```sh
npm ci
mkdir -m 700 ~/family-site && cp self-host.example.conf ~/family-site/site.conf      # look through it
npm run serve -- --config ~/family-site/site.conf                                     # http://localhost:8080
npx tsx scripts/local-admin.ts --config ~/family-site/site.conf you@example.org       # in a second terminal: a temporary password
```

There is no monthly bill; in return the machine, HTTPS (a reverse proxy of your choice) and the backups are yours to look after, and email
goes out only if you have a mail server. **[docs/self-hosting.md](docs/self-hosting.md) has all of it**, and how to bring a site over from AWS.

## Connecting an AI assistant

The site is also an MCP server, at `https://<your domain>/mcp`, wherever it runs. A relative adds that address as a connector to Claude or another
assistant and signs in as themselves. The assistant can search and read what they can, and send in findings with their
sources, which wait for review like anyone's. Research is open for your own ancestors from the start; other
branches open when someone in them says yes. [docs/mcp.md](docs/mcp.md) has the steps and the rules.

## Development

Everything is TypeScript, run directly by [tsx](https://tsx.is/) and bundled by esbuild.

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

```sh
npm run typecheck
npm run test:tools                                      # the tools, the scripts and the web app
npx tsx tools/build.ts --workspace sample               # once: some of the API's tests read it
npm test --workspace services/api
npm run test:disk --workspace services/api              # the same tests on what a self-hosted site keeps its data in
npx tsx scripts/check-public.ts                         # before every push
```

The infrastructure can be checked without an AWS account, as CI does: `cp infra/config.example.json infra/config.json` (when you have
none of your own), then `cd infra && CI=true npx cdk synth --quiet -c nag=true`.

A large invented family, of any size and always the same for the same seed, for trying things at scale:

```sh
npx tsx scripts/invent-tree.ts --people 20000 --seed 1 --out /tmp/invented
FH_WORKSPACE=/tmp/invented FH_DEV_ADMIN_IS=root-father FH_DEV_INVITE_FOR=root-grandmother npm run dev
```

The read-only copy, with no sign-in and its data beside the pages (for a disk or a private server, not for the open web):
`npx tsx tools/rebuild.ts sample`, then serve `sample/site` with any file server.

House rules:

- TypeScript only: no JavaScript, Python or shell files.
- **Nothing real in the repository**: no person, family, place, domain, email address or account of anyone's. Examples use the invented
  family, `example.org` and the account `111111111111`. `scripts/check-public.ts` looks at what git would commit and fails otherwise;
  CI runs it too.
- The spec changes with the code: [docs/spec.md](docs/spec.md) is what the parts agree on.

## Security

Please report a problem privately: [SECURITY.md](SECURITY.md). The model in brief: everything of the family is behind a sign-in
with a second step, sessions are `HttpOnly` cookies the page cannot read, pictures and saved pages are handed out as links that last
minutes, only administrators invite, members suggest and administrators (or the person concerned) decide, and an assistant has the rights
of the relative who connected it and no more. The whole of it is in [docs/spec.md](docs/spec.md).

## Licence

[MIT](LICENSE). That covers the code, the invented family in `sample/`, the reference data in `db/seed/`, the
screenshots, and the home-page image `web/img/oaks.jpg` (a generated image, made with Muse by the project's author). The two
fonts in `services/api/assets/card/fonts`, which the link-preview cards are drawn with (IM Fell English by Igino Marini, Source
Serif 4 by Adobe), are under the SIL Open Font License 1.1, whose text is beside each.
