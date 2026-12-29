# Deploying and running the site

If this is your first time, start with [first-run.md](first-run.md): it goes from no AWS account and no tree to you signed in as
the first person in your own, and explains the domain, the first administrator and email step by step. This guide is the
reference behind it, and what you come back to later.

Everything runs from the repository's root on your own machine with the AWS profile named in
`infra/config.json`. Nothing deploys from CI. All scripts ignore ambient
`AWS_ACCESS_KEY_ID`-style credentials and check that the profile's account is the one in
`infra/config.json`. (The commands below say `--profile default`: put the name of yours.)

The order for a new site: prerequisites → config → bootstrap CDK → deploy → migrate the database → make the first administrator →
sign in and add yourself → invite relatives. The site answers signing in with an error until the migration (step 5) has
run. The record starts empty. Loading one from research files is [a separate matter](#if-you-keep-research-files), for
those who have some.

## 1. Prerequisites

- Node.js 26 or newer, npm 10+, AWS CLI v2. No Docker (esbuild is a dev dependency). Deploying works
  with any AWS CLI v2; the `aws dsql` commands under "Backups", "Rolling back" and "Tearing down"
  need one recent enough to list `--recovery-period-in-days` in `aws dsql update-cluster help`.
- A domain, with its public hosted zone in Route 53 of the account you deploy to, and the domain's name servers pointing at that
  zone. The site needs one: it cannot run on CloudFront's own address. How to get there from nothing, from a
  domain registered elsewhere, or with one name under a domain whose DNS stays where it is: [first-run.md](first-run.md#a-domain).
- The AWS profile is signed in to that account, with administrator rights: besides deploying, it connects to the database
  as its `admin` role to run migrations.

  ```sh
  aws sts get-caller-identity --profile default
  aws route53 list-hosted-zones-by-name --dns-name family.example.org --max-items 1 --profile default
  ```

- Dependencies installed and the service built:

  ```sh
  npm ci
  npm run build --workspace services/api
  npm test --workspace services/api
  ```

## 2. Fill in `infra/config.json`

It is git-ignored. Start from the example if it does not exist yet:

```sh
cp infra/config.example.json infra/config.json
```

```json
{
  "awsProfile": "default",
  "account": "<12-digit id from: aws sts get-caller-identity --profile default --query Account --output text>",
  "region": "us-east-1",
  "domainName": "family.example.org",
  "hostedZoneName": "family.example.org",
  "siteTitle": "Family history",
  "siteShortName": "",
  "emailFrom": "",
  "emailViaSes": false,
  "dbRecoveryDays": 7,
  "budgetUsd": 10,
  "alertEmail": "",
  "webFirewall": true,
  "offline": false
}
```

`domainName` is the site's address: the name of the hosted zone itself, or a name inside it (`family.example.org` in the zone
`example.org`). `region` has to be `us-east-1`.

`siteShortName` is optional: a shorter name for the page header (at most 40 characters), shown before
and after sign-in. Empty means the title is used.

`emailFrom` is the address the site's emails come from (registration codes, password reset, sign-in
codes); empty means `no-reply@<domainName>`. Its domain must be inside the hosted zone. Leave
`emailViaSes` at `false` for now: see "Email (SES) and two-factor sign-in" below for when to switch
it on.

The rest are optional; a config without them works and gets the values shown.

- `dbRecoveryDays`: how many days back the database can be restored to any moment (point-in-time
  recovery of the Aurora DSQL cluster), a whole number from 0 to 35. Its backup storage is billed and
  is not part of the free tier; `0` switches it off. See "Backups".
- `budgetUsd`: a monthly cost budget in US dollars. It covers the whole AWS account, not this site
  alone, and it reports and warns: it does not stop anything.
- `alertEmail`: one address that is told when spending passes the budget and when the site fails. See
  "Alerts". Empty means the budget and the alarms exist and nobody is emailed.
- `webFirewall`: a web firewall in front of the site that limits how many requests one address may
  make. It costs about $7 a month. `false` leaves it out. See "The firewall".
- `siteTagline` and `siteCredit` (not in the list above): one line about the site for the card that messages show for its
  link, and one line for the foot of the pages once someone has signed in.
- `apiMaxConcurrency` (not in the list above: leave it out at first): the most requests the API function works on at
  once, a whole number from 10 to 1000. It caps what a flood can cost. A deploy fails when the account's own limit is not
  at least 100 above it; see "The firewall" for how to read that limit and what to choose.

No administrator is named here: the first one is made in step 6. Keep personal email addresses out of git:
`infra/config.json` is git-ignored, and `alertEmail` belongs only there.

Check that it synthesizes (this does the read-only hosted-zone lookup and writes
`infra/cdk.context.json`, which is git-ignored because it contains the account id):

```sh
cd infra && npx cdk synth --profile default --quiet && cd ..
```

Optional: `cd infra && npx cdk synth --profile default --quiet -c nag=true` runs the cdk-nag
AwsSolutions checks (justified acknowledgements are in `infra/lib/nag.ts`).

## 3. Bootstrap CDK (once per account and region)

```sh
cd infra
npx cdk bootstrap "aws://$(aws sts get-caller-identity --profile default --query Account --output text)/us-east-1" --profile default
cd ..
```

## 4. Deploy

```sh
npm run deploy
```

It refuses to start unless the AWS profile is named in `infra/config.json`, no AWS credentials or
profile are set in the environment (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`,
`AWS_PROFILE`, `AWS_DEFAULT_PROFILE`: unset them), and the account that profile signs in to is the
`account` in the config (it asks STS). It then checks what would otherwise fail in the middle of a deploy, or leave it waiting for hours:
that the hosted zone exists, once, and that the public DNS points at it; that no CAA record keeps Amazon from issuing the
certificate; that CDK is bootstrapped; and, with `emailViaSes` on, that SES has verified the domain. On a first deploy any of these
stops it, with what to do; a site that runs already is only told about its domain (`--skip-checks` deploys all the same). Then it prints the account alias and the last four digits of
the account id, the region and the domain, builds `services/api` and the browser app
(`web/src` → `web/dist`), shows `cdk diff`, and deploys only after you type `deploy`. CDK then asks once more before adding IAM
permissions (`--require-approval broadening`). The first deploy takes 10-20 minutes, mostly the
CloudFront distribution and the DNS-validated certificate. Outputs are saved to
`infra/cdk-outputs.json` (git-ignored); the scripts read the live stack outputs themselves.

**The link preview.** Pasting the site's address into iMessage, WhatsApp or Slack shows a card with the
family name and a line saying it is a private record. The deploy makes it from `infra/config.json`:
`scripts/share-card.ts` draws `web/dist/share-card.png` (1200×630: the oak picture darkened, the
`siteShortName`, or the `siteTitle` without one, in the face of the site's headings, from the fonts in
`services/api/assets/card/fonts`), and the stack fills the title and
the Open Graph tags into the `index.html` it uploads, pointing at `/dist/share-card.png`. It shows
only the name and generic words, nothing from behind the sign-in. Chat apps keep a card for a while;
to see a change at once, paste the address with `?v=2` on the end. Without the image (an offline
synth) the tags that need it are left out.

**The card of a share link** (`docs/spec.md`, "Share links") is drawn by the image function, from fonts and a photograph
deployed with it. To see that a deployed function draws its words, ask it for a card of invented ones:

```
aws lambda invoke --function-name <ImageFunctionName from infra/cdk-outputs.json> --cli-binary-format raw-in-base64-out \
  --payload '{"kind":"preview","sourceKey":null,"words":{"site":"Test","title":"Fonts on Lambda","description":"If this can be read, the words are drawn."}}' card.json
node -e 'const r=JSON.parse(fs.readFileSync("card.json"));console.log(r.lines);fs.writeFileSync("card.jpg",Buffer.from(r.data,"base64"))'
```

It prints `3`, and `card.jpg` has the three lines on it. Without its fonts the function answers an error instead, and its
log has `"words":false` in the line `card_files`.

What the stack creates for the data: an Aurora DSQL cluster for the tree, accounts, invites and
suggestions (empty after the deploy); a DynamoDB table for things that expire (tokens, OAuth codes,
rate counters, sign-ins waiting for their second factor); a data bucket (pictures, uploads, database
exports) and an archive bucket (saved copies of sources).

**The stack in numbers.** One stack, `FamilyHistoryStack`: **65 resources** and 19 outputs in the
template of an offline synth (December 27th, 2026, `alertEmail` empty, `webFirewall` on). By kind: 1 Aurora DSQL
cluster, 1 DynamoDB table, 3 S3 buckets (site, data, archive) with their 3 bucket policies, 1
Cognito user pool with 1 app client and 1 group, 1 SES email identity with 1 configuration set, 1 CloudFront distribution
with 1 function, 1 origin access control and 2 response-headers policies, 1 web ACL (the firewall), 1 ACM certificate, 4
Route 53 record sets, 1 HTTP API (API, integration, route, stage), 6 Lambda functions (the api,
image, copy and export functions, and two helpers CDK uses to upload the site and to empty the site
bucket on deletion) with 6 IAM roles, 5 IAM policies, 6 log groups and 3 Lambda permissions, 1
setting for how the copy function is invoked, 2 EventBridge rules (the nightly export, the copies of cited pages), 4 CloudWatch alarms, 1 budget, 2 custom resources and the
CDK metadata resource. A deployment with an `alertEmail` adds the alert topic, its policy, its
email subscription, where returned mail is told of and, with the firewall on, one more alarm (70 resources). `webFirewall: false`
leaves out the web ACL and that alarm (64, or 68 with an `alertEmail`). To count again after a change:

```sh
cd infra && CI=true npx cdk synth --quiet -c nag=true
node -e 'const t=require("./cdk.out/FamilyHistoryStack.template.json");console.log(Object.keys(t.Resources).length)'
```

Later deploys are the same command. Run step 5 again after any deploy that adds a migration. The
site shell (`web/`) is uploaded by the stack and the CloudFront cache is invalidated on every deploy;
`web/data/`, `web/p/` and `web/js/config.js` are never uploaded (`js/config.js` is generated as
`window.FH = {"mode":"api", ...}`).

## 5. Migrate the database

```sh
npx tsx scripts/db-migrate.ts
```

It connects to the cluster as the database's `admin` role, with a short-lived token signed by your
AWS profile (no password exists), and applies the files in `db/schema/` that have not been applied
yet: the schema `fh`, its tables, and the three database roles the Lambdas connect as. It then maps
each role to one Lambda's IAM role, taken from the stack outputs:

| Database role | May | Mapped to (stack output) |
|---|---|---|
| `fh_api` | read and write rows, not change the schema | `ApiRoleArn` |
| `fh_export` | read only | `ExportRoleArn` |
| `fh_copier` | read sources, write their files and what became of fetching them; nothing else of the record | `CopierRoleArn` |

The stack lets those three IAM roles connect (`dsql:DbConnect`) and nothing more; it is this mapping
that says which database role each one becomes. Nothing but this script connects as `admin`.

The script is idempotent: run it as often as you like. Run it again after every deploy that adds a
migration, and after any deploy whose diff replaces `ApiFnRole`, `ExportFnRole` or `CopyFnRole` (the mapping is to
the role's ARN).

After the migrations the same command loads the two generic seed files (general history, nothing
about the family): the shared timeline from `db/seed/historical-events.json` into
`fh.historical_event`, and wars with their sides and principal battles from
`db/seed/conflicts.json` into `fh.conflict`, `fh.conflict_side` and `fh.battle`. It is idempotent: an unchanged entry is not touched, a changed one updates its
row, a seeded row the file no longer has is removed, and without the file nothing happens. To load it
on its own, or to see what it would do: `npx tsx scripts/db-seed.ts [--dry-run]`.

## 6. Make the first administrator

Self sign-up is off, nobody can register without an invite, and only an administrator can make an invite on the site. So the first
account is made from outside it, with your AWS access:

```sh
npx tsx scripts/create-account.ts you@example.org --admin
```

It makes the user in the Cognito user pool with a temporary password, which AWS emails and which works for a day, adds it to the
`admins` group, and says what comes next. It touches no database, so it works on a site with nobody in it, and it can be run again: for a
new temporary password, or to add an account that exists to the group. The same can be done by hand in the Cognito console:
[first-run.md](first-run.md#or-in-the-aws-console) has the steps, and those of the first sign-in.

An account made in the pool has no row in the database until its first sign-in, when the site makes it (`provision` in
`services/api/src/deps.ts`). It is then **unlinked**: tied to nobody in the tree. An administrator adds themselves
(`POST /api/setup/identity/add`): on an empty record that is the first page they see, and the person they add
becomes the root the tree is built around (`docs/spec.md`, "Research scope and consent"). In a record that has people, the site
first looks for them in it. `--person <person id>` (in the console: the attribute `custom:person_id`) says who an account is
beforehand (it can be added to the user afterwards); the site then only asks "Is this you?".

Admin rights are membership of the pool's `admins` group and nothing else: adding someone to the
group in the console, or removing them, takes effect when their session next renews (at most an
hour). The site's own **make admin / remove admin** buttons change the same group.

Further admins are made (and unmade) on the site under **Admin → Users**, which takes effect at
once, or from the command line with `npx tsx scripts/make-admin.ts <email>` (`--remove` takes the role away), which takes
effect when the account's session next renews (at most an hour). The script changes the `admins`
group and nothing else. To be made an admin the account must exist and have completed its
registration, and the script refuses to remove the last administrator.

### When the only administrator loses their phone

If you are the only admin and lose the phone with your authenticator app, nobody on the site can
help you sign in again. Do it with the AWS CLI (the pool id is the `UserPoolId` stack output),
then sign in with your password and set it up again:

```sh
aws cognito-idp admin-set-user-mfa-preference --profile default --user-pool-id <UserPoolId> --username you@example.com \
  --software-token-mfa-settings Enabled=false,PreferredMfa=false
aws cognito-idp admin-delete-software-token --profile default --user-pool-id <UserPoolId> --username you@example.com
```

(Once emailed codes are on, add `--email-mfa-settings Enabled=true,PreferredMfa=true` to the first command: your next sign-in
then asks for a code sent to your address.)
A second admin makes this unnecessary.

## 7. Invite relatives

**Only administrators can invite**, and each invite is for one named person in the tree. Add them to the tree first; then
**Admin → Invites**, or **Invite to the site** on their page under **Admin → People**.

**By email** (once `emailViaSes` is on, below). Choose the person, type their email address, add a few words if you like, and
**Send the invitation** (the address is asked for twice). The site emails them from your own domain; you are not shown the link. They open it, choose a password,
type in the code the site then emails them, and are in, as that person: nothing waits for you. So check the address: whoever
has that mailbox becomes that person. The invitation works for that address only, once, for as many days as you say (30 at
most). The list underneath says where each went and what became of it; **Send again** makes a new link and ends the one before,
and **Revoke** ends it, also after it was opened, until somebody has signed in with it. When they have joined you get an email that says so: as whom,
and at which address. If that is not who you meant, disable the account from there. A mistyped address: invite the
same person again at the right one, and the first link stops working. One address is sent at most three a day.

**By a link you send yourself.** Choose **Copy a link**, and create the invite. The link and its code are shown: send one of
them to that person and to nobody else. Until the invite is used, revoked or runs out, **Copy link** beside it in the list gives the link again
(for a group link too, while it has places left). An invite made before the site kept its links has no such button: its link is the one shown when it was made. An invite works for one registration and then stops. What the person does: open the link, enter an email
address and their names; enter the registration code the site emails them, together with a password of their choosing (the code works
for one day, and the page can send a new one); and then the second step of signing in: one more emailed code, or an
authenticator app while `emailViaSes` is off.

Whoever registers with such a link becomes that person's account. Because a link can end up with somebody else, the site
first shows them that person's name, birth year and parents and asks "Is this you?": yes opens the site at once;
no removes the link and tells the administrators (a notice on the admin pages), and they are asked
who they are instead. Somebody invited by email is not asked; they are told whose page is theirs, with a "This is not me" that
does the same. Members cannot change a link afterwards; **Admin → Users** has **Change**,
**Remove link** and, for a link a member found themselves, **Confirm**.

The other way to give someone an account is to create it in the user pool yourself (step 6:
`scripts/create-account.ts` or the console, with or without a person id). There is no way in that
does not start with an administrator: the user pool does not accept sign-ups, and the API creates
an account only after it has checked an invite.

**Someone who signs in without being linked** (an account you made in the pool without a person
id, or someone who answered "no") types their full name and date of birth. If that matches someone
in the tree (the same or a close name and the same birth year; at most three people are shown, each
with name, birth year and parents only) they confirm, and can use the site at once; you get a
notice and confirm or undo the link under **Admin → Users**, and until you confirm it their branch
does not open for other people's research. If nobody matches they tell you who they are, and you
approve the request (which creates their entry in the tree, with the parents you choose) or decline
it with a note.

**What members change by hand** shows to the family straight away, on their own page and, once you have confirmed who they are, on anybody's.
Two things do not: only an administrator removes a person from the tree, and a picture for the page of somebody who has an account
waits for them or for you. What an AI assistant sends waits for its member or for you, unless its member lets that assistant make changes. **Admin
→ Change log → What members changed** lists all of it, newest first, with "Undo this change", and says how many are new since you last looked. To have
changes wait for approval instead, set `"memberChanges": "approve-first"` in `infra/config.json` and deploy. (The older setting
`selfContributions` is no longer read.) Every picture is re-encoded by a small function before anyone sees
it (metadata such as the GPS position is dropped and the upload is deleted); photos saved as HEIC
cannot be read and the site asks for JPEG or PNG.

**When someone cannot get in** (a lost phone, or a forgotten password with codes by email): **Admin → Accounts → Manage →
Help them sign in again**. Speak to them first, to be sure it is them who asks. They are signed out everywhere, and an email
tells them what to do: with emailed codes on, a button for choosing a new password, which works once, for three days. Their assistants and personal tokens are
disconnected too, unless you take the tick off. With emailed codes
off, they set up the authenticator app again at their next sign-in, and until then their password alone is enough to do so.
It is recorded with your account and the time.

## Email (SES) and two-factor sign-in

Two-factor sign-in is required from the first deploy, with an authenticator app. Codes sent by email, which ask
nothing of a relative but their mailbox, and invitations sent by the site itself, need the site to send its email through Amazon SES instead
of Cognito's built-in sender, and that takes two things that cannot be done in one deploy:

1. **The domain must be verified.** The stack creates the SES identity for the domain of `emailFrom`
   and writes its three DKIM records (`<token>._domainkey.<domain>` CNAMEs) into the hosted zone.
   Existing MX and SPF records are not touched and none are added: mail leaves with Amazon's return
   path and passes DMARC on its DKIM signature. Verification usually takes a few minutes. Check it:

   ```sh
   aws sesv2 get-email-identity --profile default --region us-east-1 --email-identity <EmailIdentity output> \
     --query '[VerifiedForSendingStatus, DkimAttributes.Status]'
   ```

2. **SES production access must be requested: the one step a person has to do.** A new SES account
   is in the sandbox. In the sandbox SES delivers only to addresses you have verified one by one, so
   if the pool were switched to SES now, registration-code and password-reset emails to your
   relatives would silently not arrive. Request production access in the SES console (**Account
   dashboard → Request production access**; mail type *Transactional*, the site's address, a sentence
   saying the mail is sign-in and registration codes for an invite-only family site with a few dozen
   members) or with `aws sesv2 put-account-details`. AWS usually answers within a day.

When both are done, set `"emailViaSes": true` in `infra/config.json` and run `npm run deploy`
again. From then on the pool's emails come from `emailFrom` through SES; a new member first types in a code that was emailed to
them, and is then asked how they want to sign in from then on: with an authenticator app, or with codes by email (one press, and nothing to
install). Either can be changed later on the account page, as can the email address; and the Invites page sends invitations. Members who have an
authenticator app keep it. (Do not switch it on earlier: the deploy fails if the identity is not verified, and in the
sandbox the site could not email your relatives.) The first such deploy lets Cognito create its
service-linked role for SES, which needs `iam:CreateServiceLinkedRole`; the CDK deploy role has it.

What members should know about emailed codes: no password-reset code goes to a mailbox
that is also the second step, for then the mailbox alone would open the account. So someone who signs in with emailed codes (alone or as a backup)
cannot use "Forgot your password?" on their own, and the site says so where they sign in. An administrator helps them:
"When someone cannot get in", above. With an authenticator app only, password reset by email works.

**Security notices.** The API emails an account holder when their password was reset, their second
step was set up or reset, their admin rights changed, or their account was disabled, enabled or
removed. It sends them itself through SES (`ses:SendEmail`, from `emailFrom` on the stack's domain
identity only), whether or not `emailViaSes` is on. Until SES production access is granted (step 2
above), only notices to addresses on the site's own domain arrive; the rest are refused by SES, and
each refusal is one `notice_failed` line in the api function's log. The change itself always goes
through. Nothing needs switching on once access is granted.

### The first real invitation

A few things about Cognito can only be seen in a real pool; the site is built to refuse when they are not as expected. Try them once, on the day you switch
emailed codes on, with an address of your own that has no account and a relative (or yourself, under another person) to be invited:

1. **Send the invitation, open it, choose a password.** The page must ask for a code from your email. If it says *We could not send you a
   sign-in code just now*, Cognito did not take codes by email for a new user: look for `email_codes_not_set` in the api function's log. Nobody can get in half
   way, and links sent by hand end the same way until it is solved.
2. **Type in the code, and stop** at "How do you want to sign in?". Close the browser and sign in again: password, code, the same
   question. Choose codes by email. You are told by email that the person has joined.
3. **Account page, Signing in, after a quarter of an hour**: *Change how you sign in* → *Set up an app* asks for the password (if it does not, renewing a
   session moves its `auth_time`). The right password goes on; if it is refused as wrong, this pool does not let a password be "changed" to
   itself, which is how the site checks it. Leave the page without finishing: the next sign-in must still be by email.
4. **Sign in as somebody who had an authenticator app before**, for example yourself: the app's code is asked for, as ever, and no app is to be set up.
   Begin *Set up a new app* and leave it: the old app must still work.
5. **An account made with `scripts/create-account.ts`**: temporary password, a new one, then the emailed code. Not a refusal, and never straight in.
6. **Change that account's address** to another of yours: the code comes to the new one, and signing in with the new address works at once, with the old one no
   longer.
7. **A session's cookie is no use for another account.** With the browser's developer tools change the account id at the front of the `fh_rt` cookie to
   another account's and load `/api/auth/refresh` as the page does: it must answer 401.
8. **Codes by the dozen.** The site sends an address at most 10 sign-in codes an hour. Whether Cognito stops sooner is not documented; if it does the page says
   "too many attempts", and nothing is wrong.

### Mail that comes back

Amazon asks a sender to notice bounces (the address does not exist) and complaints (somebody pressed "spam"), and to stop writing
there; an account whose rates stay high is stopped, and then no code reaches anybody. For a family that means one thing above
all: type a relative's address with care. What the stack does:

- The site's own mail (invitations and notices) carries a *configuration set*. Amazon writes no more to an address that
  bounced or complained, and with an `alertEmail` you get a message about each, as Amazon writes it: look for `"eventType"` and
  the address after `"destination"`. For a bounced invitation, send another to the right address.
- Two alarms watch the rates of the whole account, the sign-in codes of Cognito included, at the marks Amazon recommends: 2 %
  bounced, 0.1 % complained. In a small family one bounce is easily more than 2 %; it is worth a look and no more.
- To write again to an address that is on Amazon's list (it was full, or reported by mistake): **Amazon SES → Suppression list**.


## If you keep research files

**Optional.** Most sites never need this: their tree is made on the site. It is for a family whose research is already in files, in
the shape of a *workspace* ([research-files.md](research-files.md)). The scripts here say so and stop when there is no workspace.

The tree goes into the database; pictures and saved sources go to S3. Run the migration (step 5) first: it loads the
general history that the import ties the family's service records to.

```sh
npx tsx scripts/import-workspace.ts --dry-run      # what would change
npx tsx scripts/import-workspace.ts                # write it
```

The data comes from your workspace: `FH_WORKSPACE` if set, else `./family-history`. The import reads
the built files `<workspace>/site/data/*.json` and `<workspace>/api-data/copies.json`, and two
research files when they are there, `research/_supplements/journeys.json` (journeys) and
`research/_supplements/structured.json` (work, milestones, service detail, names, the people a family
enslaved, other ties, conflicting evidence, organisations), and writes them to the database in
batches. It is idempotent: a second run with nothing changed changes
nothing, and a run that was interrupted can simply be started again.

Then the files:

```sh
npx tsx scripts/publish-data.ts --dry-run     # pictures: <workspace>/site/p/* -> s3://<DataBucketName>/media/
npx tsx scripts/publish-data.ts
npx tsx scripts/sync-archive.ts --dry-run     # saved copies: <workspace>/archive -> s3://<ArchiveBucketName>/
npx tsx scripts/sync-archive.ts
```

Both upload only what changed and list it. A picture or a saved copy that you removed for good on the site is still in
the workspace, and is not uploaded again: both ask the database which those are and say how many they left out (a number,
never which). When the database cannot be asked they upload nothing; with `--dry-run` they say so and list the files all
the same. `--delete` also removes objects that no longer exist
locally (both buckets are versioned, so a removed object can be restored for a while).

Links in the workspace are not followed: a file there can be put in place by a research agent, and a link could name any
file of your computer. Both scripts skip them, say how many there are and which, and leave alone what the bucket has under
their names. When `site/p`, `archive` or a branch's `cache` is itself a link, `publish-data` and `sync-archive` stop (a
linked `cache` is left out): put the folder itself there. The workspace as a whole may be reached through a link.

`publish-data` publishes the pictures and nothing else, whatever its name says: it builds nothing,
uploads no JSON, and ends by naming the import above as the next step. Its `--delete` removes only
pictures that an earlier build put under `media/` and this build no longer has; run the import
first, so that the database no longer points at them. Pictures that members added on the site are
in the same prefix and are never touched. The invented family in `./sample` is published only when
it is named (`--workspace sample` or `FH_WORKSPACE=sample`).

The pages the site fetched itself are under `web/` in the same bucket and only there: the sync leaves that prefix
alone, also with `--delete`.

The archive holds the saved copy of every cited source. Signed-in relatives open a copy from the
"Saved copy" marks beside each source: the API answers with a five-minute link to one object under
`sources/` in the archive bucket. Which copies exist comes from `copies.json`, which the import
loaded, so run the import and the archive sync together after a data build: a copy listed but not
yet synced answers with S3's "not found" page. The same script uploads the page text researchers
saved by hand (`research/<branch>/cache/*.txt`) to `cache/<branch>/`.

### The first administrator of an imported record

`scripts/create-account.ts` (step 6) works here too, and `--person <your person id>` ties the account to you at once. The
other way is an invite made from your machine for one person of the record:

```sh
npx tsx scripts/db-bootstrap-admin.ts --find "<your name>"           # look your person id up
npx tsx scripts/db-bootstrap-admin.ts --person <person id> [--expires-days N]
```

`<person id>` is you in the tree (on the site it is the end of a person's page address,
`#p-<id>`). The script writes one single-use invite for that person into the database (3 days
unless you say otherwise, never more than 30) and prints the registration link. It refuses once
the database has an administrator.

1. Open the link. The registration page opens with the invite filled in: enter your email address,
   a password and your names.
2. The site emails you a registration code (sent by Cognito's default sender, about 50 emails a
   day; check spam). Enter the code together with your password on the page where you registered.
   The code works for one day; if it does not arrive or has run out, ask the page to send it again,
   which issues a new one.
3. Finish the second step (a code by email and then the question how you want to sign in; an authenticator app while `emailViaSes` is off), and answer "Is this you?".
4. Make that account an administrator:

   ```sh
   npx tsx scripts/make-admin.ts you@example.com
   ```

   The script adds the account to the pool's `admins` group and changes nothing else. Sign out and
   in again (an open session would pick the group up by itself when it next renews, within an
   hour): the admin pages (review queue, invites, users) are now in the menu.

### Bring approved suggestions back to the research

An approved suggestion is already part of the record: its patch became rows in the database when
you approved it, and the import leaves such a record alone until the research itself changes it.
Nothing has to be folded in for the site. To give the research workspace the same facts (a
correction to carry into a findings file, a re-check to log, a scan to keep with the sources),
export the tables to a private folder and read them there:

```sh
npx tsx scripts/db-export.ts --to <a private folder outside the repository>
```

It writes `<folder>/<date>/<table>.ndjson` for every table: `suggestion` (what was sent, its
sources, the decision, a report's answers), `attachment` (the files sent with it and where each
approved one is kept) and `change_log` (the record before and after each change) are the ones the
research reads. The approved files themselves are in the data bucket under
`uploads/approved/<suggestion id>/`. After changing the workspace, rebuild it and run the import
above again.

## Uploads

Attachments (scans sent with a suggestion or a help-wanted report) are uploaded by the browser
straight into `uploads/quarantine/` in the data bucket, exactly as sent (a phone photograph carries
the GPS position of where it was taken). When the suggestion is sent each file leaves quarantine
for `uploads/attached/`: a JPEG, PNG or TIFF is rewritten there by the image function with no
metadata (no EXIF, GPS, XMP, IPTC, colour profile or text; turned upright; same pixel dimensions and
format) and the original is deleted in every version; a PDF is moved unchanged. Approved files are
copied from there to `uploads/approved/`, and an approved scan of a source is copied on into
`sources/` in the archive bucket. Lifecycle rules (`infra/lib/storage.ts`): what is still in
`uploads/quarantine/` after **3 days** (unused uploads) expires, and its older versions a day later;
`uploads/attached/` (files of suggestions never approved) expires after 180 days, older versions a
day later; expired delete markers under `uploads/` are removed.

## Alerts

The stack always creates a budget and four alarms, and emails about them only if `alertEmail` is set:

- **A monthly cost budget** of `budgetUsd` US dollars (AWS Budgets), for the whole account. Emails
  when the month's spending passes 80 % and 100 % of it, and when the month is forecast to end above
  it. AWS works the figures out a few times a day, so this is a warning and not a cap.
- **An alarm on the api function**: 5 or more failed invocations in 5 minutes (it threw or timed
  out; an error page the API answered on purpose does not count).
- **An alarm on the nightly database export**: any failed run.
- **Two alarms on the account's email**: 2 % bounced, 0.1 % reported as spam. See "Mail that comes back".

With an `alertEmail` and the firewall on there is one more:

- **An alarm on the firewall**: it blocked 20 or more requests in 5 minutes. See "The firewall".

The alarm emails go through an Amazon SNS topic. After the first deploy with an `alertEmail`, that
address gets one message from AWS Notifications asking to confirm the subscription: follow its link,
or no alarm email is ever delivered. Budget emails need no confirmation. Changing or removing
`alertEmail` is a redeploy (the budget is replaced by a new one, and a new address is asked to
confirm). Without an `alertEmail` the same budget and alarms can be read in the Billing and
CloudWatch consoles.

## The firewall

The API's own throttle is one bucket for the whole site, so without something in front of it one
stranger sending requests can hold sign-in, the app and the assistants' endpoint at "too many
requests" for everyone. The stack therefore puts an AWS WAF web ACL (`infra/lib/firewall.ts`) on the
CloudFront distribution. Everything is let through except what goes over one of two limits, each
counted per client address over the last 5 minutes:

| Limit | What it counts | Requests in 5 minutes |
| --- | --- | --- |
| `AnonymousRatePerAddress` | what needs no sign-in: `/api/auth/*`, `/oauth/register`, `/oauth/token`, `/oauth/authorize`, share links `/s/*` | 150 |
| `ApiRatePerAddress` | every request to the site, its own pages, scripts and styles included | 3,500 |

The first goes by the path in every way it can be written (`//api/auth/…`, `%61uth`, dots, capitals). The second
goes by no path at all: a rule that names paths can be told another one than the site then answers. Of its 3,500,
500 are for the site's own files: a first visit fetches 8, and all there are is 20. A request over a limit is
answered `429` with a line of plain text saying to wait a few minutes, and the address is let through
again by itself once it slows down. A person does not get near these limits: several relatives at one
home address share a count and have room in it. To change a limit, edit it in `infra/lib/firewall.ts`
and deploy. Behind the firewall the API's throttle is 500 requests a second with a burst of 1,000 (20 and
50 without it). One address at its limit makes just under 12 a second and is never blocked for it, so three dozen
such addresses use 420 of the 500 and the family keeps 80; it takes 43 to fill it.

The limits are approximate: AWS WAF may take from seconds to a few minutes to notice an address that
is over one. A crowd of addresses gets a count each, and 43 or more can still fill the API's bucket together.

**The site has no IPv6 address, because of these limits.** AWS WAF counts each IPv6 address by itself. Its
developer guide lists what a rate-based rule can count by (the source address, an address in a header, the network
operator's number, a label, headers, cookies, the path …) and a part of an address is not among
them. (Read on December 27th, 2026; the guide's document history was last updated on December 23rd, 2026, and its newest
entry on what these rules count by is of June 2025.) One home line has 2^64 IPv6 addresses or more, so a limit per
address would limit nobody. The distribution therefore has IPv6 switched off (`enableIpv6: false` in
`infra/lib/site.ts`) and there is no AAAA record. A visitor whose network is IPv6 only, as some phone networks are,
reaches the site through their carrier's translation to IPv4, as they reach every other site without IPv6. Should
AWS WAF learn to count by network, use that and switch IPv6 on again.

**What it blocked.** In the console: AWS WAF, scope **Global (CloudFront)**, the web ACL
`FamilyHistoryFirewall`, then its traffic overview: how many requests each rule turned away, and when. There are no
sampled requests to look at, on purpose: a sample keeps the path, and the path of a share link is its secret. Which
addresses are over a limit at this moment can be asked from your machine, for one rule:

```sh
ID=$(aws wafv2 list-web-acls --profile default --region us-east-1 --scope CLOUDFRONT \
  --query "WebACLs[?Name=='FamilyHistoryFirewall'].Id" --output text)
aws wafv2 get-rate-based-statement-managed-keys --profile default --region us-east-1 --scope CLOUDFRONT \
  --web-acl-name FamilyHistoryFirewall --web-acl-id "$ID" --rule-name ApiRatePerAddress
```

The CloudWatch metric is `AWS/WAFV2` `BlockedRequests` (dimensions `WebACL=FamilyHistoryFirewall`,
`Rule=ALL` or a rule's name), in us-east-1. There is no request log: that would be one more thing to
pay for.

**What it costs.** These are AWS's published prices as read on December 27th, 2026; check the
[AWS WAF pricing page](https://aws.amazon.com/waf/pricing/) before relying on them, since AWS has
announced that they change on February 1st, 2027.

| | Through January 31st, 2027 | From February 1st, 2027 |
| --- | --- | --- |
| Fixed, per month | $5 web ACL + 2 rules × $1 = $7.00 | $0.01 an hour for the one distribution ≈ $7.30 |
| Requests | $0.60 a million | $0.60 a million |
| A small family, say 200,000 requests a month | $7.00 + 0.2 × $0.60 = **$7.12** | $7.30 + $0.12 = **$7.42** |
| The same with a million | $7.60 | $7.90 |

Every request to the distribution counts, the site's own files and blocked ones included. No managed
rule groups are used (they are charged for, and the limits are what this site needs) and nothing is
logged. The alarm is one more CloudWatch alarm: free while the account has ten or fewer, about $0.10 a
month after that.

**What a flood can cost.** The throttle is the ceiling: 500 requests a second, day and night for 30 days, are 1.3 billion
requests. Nobody small gets there by accident, and the budget alert is sent within a day; but this is the worst a
month could come to, at the public prices of us-east-1 as read on December 27th, 2026 (check the pages:
[API Gateway](https://aws.amazon.com/api-gateway/pricing/), [Lambda](https://aws.amazon.com/lambda/pricing/),
[CloudFront](https://aws.amazon.com/cloudfront/pricing/), [WAF](https://aws.amazon.com/waf/pricing/),
[CloudWatch](https://aws.amazon.com/cloudwatch/pricing/)), free tiers left out:

| For 1,296 million requests | Price | A month |
| --- | --- | --- |
| API Gateway (HTTP API) | $1.00 a million up to 300 million, then $0.90 | $1,196 |
| Lambda, requests | $0.20 a million | $259 |
| Lambda, time: 1 GB for 0.05 s each | $0.0000133334 a GB-second | $864 |
| CloudFront, requests | $0.01 for 10,000 | $1,296 |
| AWS WAF, requests | $0.60 a million | $778 |
| CloudWatch Logs: two lines, about 0.8 kB together | $0.50 a GB | $518 |
| **Together** | | **about $4,900** ($160 a day, $7 an hour) |

At the 50 a second there was before it was a tenth of that, and five machines could shut the family out. Requests that
the firewall blocks cost only the last WAF and CloudFront cents. Someone who uses the API's own address (below) is refused
there, which costs less than half of this, but can do it from one machine.

**Capping the function.** `apiMaxConcurrency` is the most requests the function works on at once (Lambda's reserved
concurrency; it costs nothing itself). It caps the line that can grow: a slow request, a cold start or a costly
one takes longer than 0.05 s, and each one at work all month is 2.6 million GB-seconds, $34.56. So 50 is at most
$1,728 a month whatever is asked of it. A request over it is turned away at once by the gateway (`429` or `503`) and the
app asks again by itself, up to five times. It also reserves: those 50 are kept for this function, and the account's other
functions share the rest.

Read the account's limit first:

```sh
aws lambda get-account-settings --profile default --region us-east-1 \
  --query "AccountLimit.[ConcurrentExecutions,UnreservedConcurrentExecutions]" --output text
```

Lambda insists that 100 stay unreserved, so the second number must be at least 100 more than what you choose, or the
deploy fails (and rolls back). A new account often has a limit of 10: then leave the setting out (the limit itself is the
cap, and a low one: ask for more under Service Quotas, AWS Lambda, "Concurrent executions"; 1,000 is the usual value).
With 1,000, choose **50**: 500 requests a second at 0.05 s each are 25 at once, so a flood at the throttle leaves
half of it. Under 30 a flood would fill the function before the throttle, which is the thing to avoid. To see what is
used, look at `ConcurrentExecutions` of the api function in CloudWatch. To take it off again, remove the line and deploy.

**Switching it off.** `"webFirewall": false` in `infra/config.json`, then `npm run deploy`: the web
ACL and its alarm are removed and the charge stops. One client can then hold the whole site at `429`.

**The API's own address.** The HTTP API also has an address of its own,
`https://<api id>.execute-api.us-east-1.amazonaws.com`, which does not pass CloudFront and so not the firewall. The site
does not publish it. CloudFront adds a header, `x-fh-edge`, to everything it sends to the API (`customHeaders` of the one
API origin in `infra/lib/site.ts`; it writes over one that a visitor sends), and the function answers `403 Forbidden` to
a request without the right value before it does anything else (`services/api/src/handler.ts`).

- *Closed by that*: every route. At that address nobody can guess at sign-ins, codes or invites past the limits per
  address, register apps, or make the function work: nothing is read from the request, the database or the table.
- *What remains*: the request itself. API Gateway cannot be told to turn it away, so a refused one still counts against
  the throttle of 500 a second that relatives share, and still costs the gateway's request, a millisecond or two of the
  function and its log lines: at the full throttle for a month about $2,000 of the $4,900 above. The function writes
  `refused_at_own_address` at most once a minute from each warm copy of it, with nothing about the request; the refusals
  are also in the gateway's access log, as `403`. If somebody has the address and floods it, a new HTTP API (a new construct
  id in `infra/lib/api.ts`) gets a new address.

The value is the last part of the stack's own id (`EDGE_KEY`; `infra/lib/family-history-stack.ts`). It is not in the
repository, in an output or in anything the site sends out, and it is far too long to guess through the throttle, though a
part of it is only the time the stack was made. It is an identifier all the same and no password: whoever can read the AWS account can see it (in the stack's ARN, on the tags of its resources, in the
function's settings), and `cdk deploy` prints that ARN when it is done, so leave that line out when you show somebody a
deploy. All it opens is this one door, past the limits per address: every route behind it still asks for a sign-in or a token.

It never changes while the stack lives, so a deploy needs no order of its own. Only a stack that was last deployed
**before CloudFront sent this header** needs two: the function changes within seconds and CloudFront takes minutes, and
until it is done the site would refuse its own visitors. Deploy commit `1b2aa43` first (it sends the header and refuses
nobody), wait until the distribution says **Deployed**, then deploy the newest. The same holds if you ever change the value:
first a function that takes the old and the new one, then the header, then a function that takes the new one only.

To see that the door is closed and the site is open (it prints two numbers, `403` and `200`, and neither the address nor the key):

```sh
API=$(aws apigatewayv2 get-apis --profile default --region us-east-1 \
  --query "Items[?Description=='Family history site API, MCP and OAuth endpoints'].ApiEndpoint | [0]" --output text)
curl -s -o /dev/null -w '%{http_code}\n' "$API/api/health"
curl -s -o /dev/null -w '%{http_code}\n' "<SiteUrl>/api/health"
```

## Backups

- **The database, to any moment**: point-in-time recovery of the DSQL cluster, `dbRecoveryDays` days
  back (default 7). The window starts when it is switched on and grows to the full period; making
  the period shorter throws the older part away at once. Billed by the backup storage it uses. See
  what can be restored:

  ```sh
  aws dsql get-cluster --identifier <DbClusterId> --query recoveryDetails --profile default --region us-east-1
  ```

- **The database, every night**: at 08:15 UTC a Lambda (`ExportFunctionName`) writes an export to
  `s3://<DataBucketName>/exports/<date>/`. Each night's export is kept 35 days and then removed by a
  lifecycle rule. It does not depend on point-in-time recovery, and it is the copy you can read and
  keep elsewhere. Make one by hand at any time, for example before a risky import:

  ```sh
  npx tsx scripts/db-export.ts
  ```

- **Pictures, uploads and saved sources**: both buckets are versioned. An overwritten or deleted
  object can be brought back for 90 days in the data bucket and 365 days in the archive bucket.
  Removing something for good on the admin pages deletes every version; that is its purpose.
- **The DynamoDB table** holds only things that expire by themselves (tokens, OAuth codes, rate
  counters, sign-ins in progress). Point-in-time recovery is on (35 days), and it is rarely worth
  restoring: at worst people sign in again.
- **Accounts** are in the Cognito user pool, which has no backup of its own. It has deletion
  protection and is kept when the stack is deleted.

What is entered on the site (accounts, invites, suggestions, approvals) exists only in the database.
The tree itself can also be imported again from your workspace.

## Rolling back

- **A failed deploy** rolls itself back (CloudFormation). Nothing to do.
- **Bad code or infrastructure change**: check out the last good commit and deploy it again:
  `git checkout <good-commit> && npm run deploy`, then return to your branch. A migration that has
  already run is not undone by this: older code has to work with the newer schema, or the database
  goes back as well (below).
- **Bad import**: correct the workspace, rebuild, and run the import again.
- **Bad picture or archive sync**: run the script again from a good workspace, or restore previous
  object versions in the bucket.
- **The database, to a moment before the damage.** A restore never changes the cluster in use: it
  makes a new cluster with the data as it was at that moment.

  ```sh
  aws dsql create-cluster --profile default --region us-east-1 --source '{
    "pointInTime": {
      "sourceClusterIdentifier": "<DbClusterId>",
      "target": { "timestamp": "2026-11-05T10:30:00.000Z" }
    }
  }'
  aws dsql wait cluster-active --identifier <new cluster id> --profile default --region us-east-1
  ```

  The new cluster has its own id and endpoint (`<new cluster id>.dsql.us-east-1.on.aws`). Look at it
  as `admin`:

  ```sh
  export PGPASSWORD="$(aws dsql generate-db-connect-admin-auth-token --hostname <new endpoint> --profile default --region us-east-1)"
  psql "host=<new endpoint> port=5432 dbname=postgres user=admin sslmode=require"
  ```

  and copy back into the cluster in use what was lost. The site keeps using the stack's own cluster:
  there is no switch yet that points it at a restored one, and loading a whole restored cluster or a
  nightly export back is not scripted. The restored cluster takes over the original's deletion
  protection, recovery period and tags and is billed like any cluster, so delete it when you are
  done (see "Tearing down" for the two commands).
- **DynamoDB**: restore to a new table with
  `aws dynamodb restore-table-to-point-in-time --source-table-name <TableName> --target-table-name <new> --restore-date-time <ISO time> --profile default --region us-east-1`
  and copy back what you need.

## Tearing down

The stack has termination protection, and the database cluster, the data bucket, the archive bucket,
the table and the user pool are kept (`RETAIN`, plus deletion protection on the cluster, the table
and the pool) so a teardown never loses family data or accounts. Note the `DbClusterId` output
first: the outputs go with the stack.

```sh
aws cloudformation update-termination-protection --no-enable-termination-protection \
  --stack-name FamilyHistoryStack --profile default --region us-east-1
cd infra && npx cdk destroy FamilyHistoryStack --profile default
```

This removes CloudFront, the DNS records, the certificate, the API, the Lambdas, the export
schedule, the alarms, the budget and the site bucket. Deploying the stack again afterwards creates
new, empty resources: it does not pick the kept ones up.

To delete the kept resources too (irreversible), remove them by hand afterwards:

- **The database cluster.** Deletion protection has to come off first. A cluster deleted while its
  recovery period is above 0 is not gone: it stays, in status `DELETED`, restorable and billed for
  its backup storage, until that many days have passed. Setting the period to 0 first deletes it
  for good at once.

  ```sh
  aws dsql update-cluster --identifier <DbClusterId> --recovery-period-in-days 0 --no-deletion-protection-enabled \
    --profile default --region us-east-1
  aws dsql delete-cluster --identifier <DbClusterId> --profile default --region us-east-1
  ```

  `aws dsql list-clusters --include-deleted --profile default --region us-east-1` shows what is left.
- **The data and archive buckets**: empty them (all versions and delete markers) and delete them.
- **The table**: turn off deletion protection and delete it.
- **The user pool**: turn off deletion protection and delete it.

The CDK bootstrap stack (`CDKToolkit`) can stay; it costs next to nothing.

## Upgrading an older deployment

Only for a site that was deployed before the project was published. A new one needs none of this.

**Deploying over a site that is already in use.** Self sign-up is switched off in the user pool and
its two Lambda triggers are removed; nobody's account or password is touched, and people who are
signed in stay signed in until their session runs out (at most a year). The database is new and
empty, so migrate it (step 5) and import the record straight after this deploy: until then the site cannot show the tree.

**The deploy that gives the app client a secret** (the first one after December 27th, 2026). A client's secret can only
be set when it is made, so CloudFormation replaces the app client: it makes a new one, points the api function at it
(`USER_POOL_CLIENT_ID`) and deletes the old one at the end, all in the one deploy. There is nothing to configure and
no migration, and the secret appears nowhere: the function reads it from Cognito itself. What changes for people:

- **Everyone is signed out once** and signs in again as usual. Accounts, passwords, authenticator apps and links to
  the tree stay: they belong to the user pool, not to the client.
- **Connected assistants and personal tokens keep working.** They are this site's own tokens; renewing one looks the
  account up in the pool and never uses the app client.
- Somebody halfway through signing in starts again. A registration code that was already emailed still works.
- `UserPoolClientId` in the stack outputs changes. No script uses it (`create-account.ts` and `make-admin.ts` work on the
  pool), but a note of your own that holds it is out of date.

Afterwards check on the live site: sign in with password and second step; come back after more than an hour (the
session renews itself without asking); sign out and in again; "Forgot your password?" with a second browser; register
with a new invite; let a connected assistant that has been idle for over an hour answer a question. If signing in
answers "Something went wrong", look for `"event":"error"` in the api function's log: `NotAuthorizedException` there
means that Cognito refused the secret hash.

**A record that says "Washington State".** The site writes the state "Washington" ([spec.md](spec.md), "Washington"). Text stored before
is put right once, after the deploy and in this order: `npx tsx scripts/say-washington.ts` counts what would change in the database, and with
`--apply` changes it. A family with a research workspace then runs `npx tsx scripts/say-washington-files.ts <folder>` (and again with
`--apply`), `npm run rebuild -- <folder>` and the import. The database goes first: an import of the changed files before it would record
the two spellings as a difference between the research and the site.

**Assistants with administrator rights.** From the deploy that gives the app client a secret on, the rights are given to each assistant by itself,
and by nothing else. An administrator switches on **May act as an administrator** once for each assistant that is to have
them, on the Account page under *AI assistant* (or beside a personal token, under *Advanced*). Until then they are
ordinary assistants. One that was given them already keeps them.

Migration 019 (the site's own copies of cited web pages): deploy, then run the script straight after. It
makes the table `fh.source_fetch` and the role `fh_copier`, and maps the role to the copy function that the deploy
made. The migration may also go in before the deploy (older code does not mind it); the script then says that
the role is not mapped, and has to be run once more after the deploy. Until both are done the copy function's
runs fail and change nothing, the list of missing copies cannot be read, undoing the making of a source answers with an error, and a
nightly export that falls in between fails. After it, the sources that were already added on the site are fetched by the
next runs by themselves. To begin at once: `aws lambda invoke --function-name <CopyFunctionName> --invocation-type
Event --profile default --region us-east-1 /dev/null`; the function's log then has a line `source_copies` with how many were kept and
why others were not.

Migration 020 (the address of an emailed invitation: two empty columns) goes the other way round: **run the script first, then
deploy**. The code before it does not mind the columns. Should the new code be there first, everything goes on as usual, but the Invites page
offers no invitation by email until the script has been run.

Migration 024 (the code of an invite, kept so that its link can be copied again) goes in **before** the code that reads it: the Invites page and
making an invite name the new column, and answer with an error until it is there. The older code does not mind it.

Migrations 022 and 023 (searches that found nothing: a table and its index) go in either order: before the deploy the older code does not mind them,
and until they are in, the new code shows no searches and answers "The site is being updated" to whoever reports one. Everything else
works meanwhile, the nightly export included.

Migration 010 (the life story as one document): run `npx tsx scripts/db-migrate.ts`, then deploy, then
`npx tsx scripts/import-workspace.ts`, which fills `fh.person.narrative`. In that order: the new code needs
the column, and code from before it would change `summary` and `biography` under a filled one. Until the
import has run, the API composes the document when it is read.

A site that was deployed before the database existed still has the old JSON record in the data
bucket, as `data/*.json`. Nothing reads those files any more, and nothing deletes them unless you
ask:

```sh
npx tsx scripts/publish-data.ts --prune-old-record --dry-run   # lists data/<name>.json, deletes nothing
npx tsx scripts/publish-data.ts --prune-old-record             # deletes them
```

A deleted file can be restored for 90 days (the data bucket keeps old versions that long); after
that it is gone.

Attachments stored before pictures were rewritten (none on a new deployment): run
`npx tsx scripts/strip-attachment-metadata.ts --dry-run`, read the list, then run it without
`--dry-run`. It rewrites the JPEG, PNG and TIFF files under `uploads/approved/`, `uploads/attached/`
and `sources/scan-*` (archive bucket) that still carry metadata, deletes their older versions, and
leaves clean ones alone, so running it again changes nothing. It also counts what is in
`uploads/quarantine/`: a suggestion sent before this change and still undecided has its files
there, and the 3-day rule takes them, so decide such suggestions before deploying this change.
