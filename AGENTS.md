# Setting this up with an AI coding agent

You are an AI coding agent in a clone of this repository, on a person's computer, with a shell. The person wants a running site. This
file is enough to give them one, and it says when to stop and ask. Do the steps in order, check each one, and tell the person in plain
words what you are doing.

## What this repository is

A private website for a family's history: tree, life stories, places, photographs, sources. Everybody signs in with a second step, and
only an administrator can invite. It is TypeScript throughout, on Node.js 26. There are three ways to run it:

| | For | Costs |
| --- | --- | --- |
| [A. Try it](#a-try-it) | A look around, with an invented family, all in memory | nothing |
| [B. On AWS](#b-on-aws) | A real site in the person's AWS account, on their domain | about $8 a month, or about $1 without the web firewall; the domain by the year |
| [C. On this machine](#c-on-this-machine) | A real site on a machine of the person's own | no bill; they look after the machine, HTTPS and backups |

Asked to [change the code](#if-you-are-asked-to-change-the-code) instead? That is at the end.

## Before anything: ask the person

Ask these together, in one message, and wait for the answers. Leave out what they have told you already. Offer the default where there is one.

**Always**

1. Which way: AWS, this machine, or a try first? (A try needs no other answer: go to [A](#a-try-it).)
2. What is the site called? Default: `Family history`.
3. The email address of the first administrator, which is usually the person themselves.

**For AWS**

4. Which AWS CLI profile? Look at what there is with `aws configure list-profiles`. There is no default: do not guess.
   Then run `aws sts get-caller-identity --profile <profile>`, show them the account id, ask **"Is this the account the site should go
   in?"** and **wait for a yes**.
5. The site's address, such as `family.example.org`, and whether the domain's DNS is in Route 53 of that account already.
6. Mail through Amazon SES, now or later? Default: later. The first deploy is the same either way. "Now" means that they ask AWS for
   production access on the first day, and wait for the answer, so that the site can email codes and invitations itself.
7. Keep the web firewall? It stops one stranger from keeping the family out with a flood of requests, and is about $7 of the $8 a month.
   Default: yes.
8. Should somebody be emailed when the monthly budget ($10) is passed or the site fails? Default: nobody.

**For this machine**

4. Where should the data folder be? Default: `~/family-site`. It has to be outside this repository, on a local disk.
5. Who opens the site, and how? Only this machine (the default), a domain with HTTPS through a reverse proxy, or other machines on a home
   network they trust.
6. A mail server that sends for them (host, port, user, sender's address), or none? Default: none. Do not ask for its password: they
   type that into the file themselves.
7. Where should the file with the backup passphrase be, and where the backups? Defaults: `~/family-backup-words` and `~/family-backups`.
   Say that a backup on the same disk is lost with the disk.

## Rules

- **Nothing that costs money or changes the outside world without a yes in this conversation.** That is a deploy, `cdk bootstrap`, any
  other cloud resource, a domain, a DNS record. First show what will be made and what it costs, then wait. A yes to one is not a yes to the next.
- **Never commit** `infra/config.json`, `family.config.json`, a data folder, or anything of a private workspace (`family-history/`): they hold
  a family's private data or name their account. Git ignores the first two and the last; add files by name, never with `git add -A`.
- **Never print, log or commit a secret.** Do not open `site.conf` once a mail password is in it, `keys.json`, or a passphrase file. A
  temporary password is shown once, for the person: they copy it, and you do not repeat it. (The login of the try in A is invented and may be shown.)
- **Never put a password or passphrase on a command line**: other users of the machine and the shell's history can see it.
- **Never weaken a setting to get past an error.** When `npm run serve` refuses an unsafe configuration, or the deploy's checks stop it,
  the refusal is right: explain it and ask. That goes for `ALLOW_PLAIN_HTTP`, `ALLOW_PUBLIC_PROXY_RANGES`, `PROXY_ADDRESSES`, a backup with
  `--unencrypted`, and `--skip-checks`.
- **`scripts/db-migrate.ts` works on the live database.** It takes three forms only: nothing (migrate), `--dry-run` (list, change nothing) and
  `--local <dir>` (a local database); anything else it refuses before it connects. Run `--dry-run` first and show the person what it lists.
- **No Docker.** The project does not use it, and nothing here needs it.
- **Before any commit** in this repository: `npx tsx scripts/check-public.ts`. It finds private data that is about to be committed.
- **Delete nothing you did not make**, and no cloud resource at all, without a yes.

Commands run from the root of the repository. Replace `<…>`, and the default folders if the person chose others.

**Commands that need a terminal.** Some ask a question, and your shell probably cannot answer it. They are marked **the person runs
this**: give them the command, with the `cd` to this folder in front, for a terminal of their own, and wait until they say how it went.

## A. Try it

1. Check, and install:

   ```sh
   node --version                        # v26 or newer; otherwise ask the person to install it from https://nodejs.org/
   lsof -nP -iTCP:8787 -sTCP:LISTEN      # nothing; otherwise start with PORT=8791 npm run dev, and use that number everywhere
   npm ci                                # a warning about install scripts is expected
   ```

2. Start it in the background, with its output in a file outside the repository:

   ```sh
   npm run dev > "${TMPDIR:-/tmp}/family-try.log" 2>&1 &
   ```

3. **It worked when** this prints `{"ok":true}` (the first start builds the invented family and can take a minute):

   ```sh
   curl -s http://localhost:8787/api/health
   ```

4. Show the person the line `admin login` of the log. They open <http://localhost:8787>, sign in with it, and are asked for a code. It is
   in the log too: `[local] sign-in code for …`. Read it to them.
5. Everything they do is in memory. This is never the place for a real family. To stop it, end the process that has the port:

   ```sh
   kill "$(lsof -t -iTCP:8787 -sTCP:LISTEN)"
   ```

`npm run dev:empty` in place of `npm run dev` shows the site on its first day, with nobody in it.

## B. On AWS

The long version, with the AWS console step by step, is [docs/first-run.md](docs/first-run.md); the reference is
[docs/deploy.md](docs/deploy.md). Everything is in the region `us-east-1`.

### B1. Check what is there

```sh
node --version                                          # v26 or newer
aws --version                                           # aws-cli/2 or newer
aws sts get-caller-identity --profile <profile>         # the account the person said yes to
env | grep -oE '^(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_PROFILE|AWS_DEFAULT_PROFILE)='     # nothing
```

- *No AWS account, no profile, or it has expired*: the person signs in, in their own terminal: `aws login --profile <profile>` (AWS CLI 2.32 or
  newer; it opens the browser). The user needs administrator rights. From nothing: [docs/first-run.md](docs/first-run.md#an-aws-account-and-the-command-line).
- *The last command prints a name*: the scripts refuse to run while it is set. `unset` it in the shell you use.

### B2. Check the domain

`<zone>` is the Route 53 hosted zone the site's address is in: the same name, or the one above.

```sh
aws route53 list-hosted-zones-by-name --dns-name <zone> --max-items 1 --query "HostedZones[].Name" --output text --profile <profile>
dig +short NS <zone> @1.1.1.1
```

**It is ready when** the first prints `<zone>.` and the second prints four names with `awsdns` in them. The first prints the next name in
the alphabet when there is no such zone, so compare it. (No `dig`: `nslookup -type=NS <zone> 1.1.1.1`.)

- *No zone, or no answer from `dig`*: stop. The person registers a domain, moves its DNS, or hands over one name under it:
  [docs/first-run.md](docs/first-run.md#a-domain) has the steps for each. A zone costs $0.50 a month, a domain is paid by the year, and
  moving name servers moves everything the domain does, mail included. It can take minutes, at worst two days.
- **Do not deploy before this is right.** The certificate is proved through the domain, and the deploy would wait for up to 72 hours.

### B3. Install, and write the settings

```sh
npm ci
cp infra/config.example.json infra/config.json          # not when there is one already: read that first, and ask
```

Change these in `infra/config.json`, and leave the rest as it is ([every field](docs/first-run.md#the-settings)):

| Field | Value |
| --- | --- |
| `awsProfile`, `account` | the profile, and the 12-digit id the person said yes to |
| `domainName`, `hostedZoneName` | the site's address, and `<zone>` |
| `siteTitle` | what the site is called |
| `webFirewall` | `false` only if they do not want it |
| `alertEmail` | the address for alerts, if they want them |

`emailViaSes` stays `false`, also for somebody who wants SES now: the first deploy makes what SES has to verify, and fails with `true`.

**Check it** without touching AWS. It ends with `fine` when the settings can be used, and names the field when one cannot:

```sh
npm run build:web && (cd infra && CI=true npx cdk synth --no-notices --quiet) && echo fine
```

The warning `Offline synth: placeholder hosted zone` is expected. `CI=true` belongs to this check alone: never set it for a deploy.

### B4. Prepare the account for CDK, once

```sh
aws cloudformation describe-stacks --stack-name CDKToolkit --query "Stacks[0].StackStatus" --output text --profile <profile> --region us-east-1
```

`CREATE_COMPLETE` or `UPDATE_COMPLETE`: it is done, go on. *Does not exist*: tell the person that this makes a small stack named `CDKToolkit` (a
bucket and some roles, which cost next to nothing), and after their yes:

```sh
(cd infra && npx cdk bootstrap "aws://<account>/us-east-1" --profile <profile>)
```

Then the first command prints `CREATE_COMPLETE`.

### B5. Deploy

**First look, without deploying anything.** With nobody to answer its question, the deploy checks the account and the domain, builds, shows
what it would make, and stops:

```sh
npm run deploy < /dev/null
```

It ends with `error: aborted`, which is right here. If it ends with `not ready to deploy`, each `problem :` line says what to do: go back to
that step, and do not add `--skip-checks`. Tell the person what will be made (a database, storage, sign-in, the site and its certificate, DNS
records in `<zone>`, a budget, the firewall if they kept it) and what it costs (about $8 a month, about $1 without the firewall;
[in detail](docs/first-run.md#what-it-costs)). Wait for their yes.

**The person runs this**, in their own terminal, because it asks twice:

```sh
npm run deploy
```

They type `deploy`, and then `y` when CDK shows the permissions. It takes 10 to 20 minutes and ends with `Deployed.`

**It worked when** this prints `{"ok":true}`:

```sh
curl -s https://<domain>/api/health
```

- *It stands still at the certificate*: the domain does not point at the zone (B2). Correct the name servers and leave it running.
- *It failed*: CloudFormation takes back what it made. Read the first `CREATE_FAILED` line, explain it, and ask before you try again.
- *`curl` cannot find the name*: this computer may remember an old answer. `dig +short <domain> @1.1.1.1` should print addresses.

### B6. Make the tables

```sh
npx tsx scripts/db-migrate.ts
```

It makes the database's tables, and loads the general history that every site starts with. Until then signing in answers "Something went
wrong". It can be run again without harm.

**It worked when** `npx tsx scripts/db-migrate.ts --dry-run` prints `nothing to apply: the schema is up to date`.

### B7. The first administrator

```sh
npx tsx scripts/create-account.ts <email> --admin
```

It prints `made`, `emailed` and `added`. AWS emails that address a temporary password, which works for a day; you do not see it. *No
email*: look in the spam folder, then run the command again for a new one.

### B8. Look, and hand over

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://<domain>/login          # 200
```

Then it is the person's turn. Tell them:

1. Open `https://<domain>/login`, sign in with your address and the temporary password, and choose your own.
2. Scan the code with an authenticator app on your phone, and keep the phone.
3. **Start your family tree**: add yourself, then your parents, partner and children.
4. Invite relatives under **Admin → Invites**. Add each to the tree first. You copy a link and send it. A second administrator helps you if
   you lose your phone.

Later, when they like:

- **Mail from their own domain**, with codes and invitations by email. The person asks for production access in the Amazon SES console, which AWS
  answers within days ([how, with words to use](docs/first-run.md#email)). When both of these print `true`, set `emailViaSes` to `true` and
  deploy as in B5:

  ```sh
  aws sesv2 get-email-identity --email-identity <domain> --query VerifiedForSendingStatus --profile <profile> --region us-east-1
  aws sesv2 get-account --query ProductionAccessEnabled --profile <profile> --region us-east-1
  ```
- **An AI assistant** that reads the record and proposes findings: [docs/mcp.md](docs/mcp.md).
- **Research they have in files**: [docs/research-files.md](docs/research-files.md).

## C. On this machine

The long version is [docs/self-hosting.md](docs/self-hosting.md). It works on Linux and macOS.

### C1. Check what is there

```sh
node --version                               # v26 or newer
id -u                                        # not 0: the site should not run as root
df -h ~                                      # room for pictures, 1 GB at the least
lsof -nP -iTCP:8080 -sTCP:LISTEN             # nothing; otherwise choose another port
npm ci
```

Not `npm ci --omit=dev`: the program that runs the site is among the development dependencies.

### C2. The data folder and the settings

```sh
mkdir -m 700 ~/family-site                   # it exists already? Stop and ask: it may be somebody's site
cp self-host.example.conf ~/family-site/site.conf
```

Every setting is explained in the file. Change these lines, by the answers:

| Who opens the site | Lines |
| --- | --- |
| Only this machine | `SITE_ADDRESS=http://localhost:8080` as it is |
| A domain, through a reverse proxy on this machine | `SITE_ADDRESS=https://<domain>` and `PROXY_ADDRESSES=127.0.0.1, ::1`; leave `LISTEN_HOST=127.0.0.1` |
| Other machines on a trusted home network | `SITE_ADDRESS=http://<this machine's address>:8080`, `LISTEN_HOST=0.0.0.0` and `ALLOW_PLAIN_HTTP=yes`. **Say first** that anybody on that network can then read passwords and the family's record, and wait for a yes. Never for a machine the internet can reach |

- `SITE_TITLE="<title>"`, in quotes.
- Another port: in `LISTEN_PORT`, and in `SITE_ADDRESS` too when the address is not a domain.
- With mail: `SMTP_HOST`, `SMTP_TLS` (`starttls` for port 587, `implicit` for 465), `SMTP_USER` and `MAIL_FROM`. The person types
  `SMTP_PASSWORD=…` into the file themselves.

### C3. Start it

```sh
npm run build:web
nohup node --import tsx services/api/src/disk/serve.ts --config ~/family-site/site.conf >> ~/family-site/site.log 2>&1 &
echo $! > ~/family-site/site.pid
```

This is what `npm run serve -- --config ~/family-site/site.conf` does in a terminal, as one process that you can stop by its number. The first
start makes the database and the keys.

**It worked when** the first prints `ok` and the second `200`, after some seconds:

```sh
curl -s http://localhost:8080/health
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8080/login
```

*Nothing answers*: read `~/family-site/site.log`. The site names every setting that is wrong, and what it refuses as unsafe. Correct the setting; do
not talk it out of the refusal.

To stop it: `kill "$(cat ~/family-site/site.pid)"`. The last line of the log is then `"event":"stopped"`.

### C4. The first administrator

**The person runs this**, in their own terminal, while the site runs. It prints a temporary password, once, and refuses to when its output does not go to a screen:

```sh
npx tsx scripts/local-admin.ts --config ~/family-site/site.conf <email>
```

Can they not open a terminal? Then run it yourself with `--password-file ~/family-site/first-password` at the end: the password goes into that new
file, which they read and delete. Do not open it.

**It worked when** it says `<email> is an administrator of <title>.` Then they:

1. open the site's address with `/login`, sign in with the temporary password (it works for a day) and choose their own;
2. scan the code with an authenticator app, or with mail type in the code that arrives;
3. **start the family tree**: add themselves, then their family;
4. invite relatives under **Admin → Invites**, each added to the tree first. Without mail they copy a link and send it.

### C5. Backups, and a restore to prove them

Make a passphrase nobody has seen, in a file only this user can read (or let the person type one of their own, at least 12 characters):

```sh
[ -e ~/family-backup-words ] || (umask 077; openssl rand -base64 24 > ~/family-backup-words)
```

**Tell the person** to open that file and copy the passphrase somewhere that is not this machine. Without it nobody can read a backup. Then name
it in `site.conf`, as `BACKUP_PASSPHRASE_FILE=` with its whole path, which `ls ~/family-backup-words` prints (`~` does not work there). Restart the site (C3) and
make a backup:

```sh
npx tsx scripts/local-backup.ts --config ~/family-site/site.conf --to ~/family-backups --keep 14
```

It prints `backup made:` and the file. Prove that it can be restored, into a folder that is not there yet:

```sh
npx tsx scripts/local-backup.ts --check <the file> --passphrase-file ~/family-backup-words
npx tsx scripts/local-backup.ts --restore <the file> --to ~/family-site-restored --passphrase-file ~/family-backup-words
```

**It worked when** they print `whole:` and `restored:` with the same number of people. The copy holds the whole record and the site's keys: after the
person agrees, delete `~/family-site-restored`, and only that.

For a backup every night, the person adds a line to their crontab: [docs/self-hosting.md](docs/self-hosting.md#backups). The files belong on another disk or
machine as well.

### C6. What is left, by their answers

- **Start with the machine**: only if they ask. Stop the site first. The systemd unit and the launchd file are in
  [docs/self-hosting.md](docs/self-hosting.md#running-it-as-a-service); replace the paths, show it to them, and let them run what needs `sudo`.
- **From the internet**: only with HTTPS. The settings for Caddy and nginx are in [docs/self-hosting.md](docs/self-hosting.md#https). The router passes on
  ports 80 and 443 and no other. Then `curl -s https://<domain>/health` prints `ok`.
- **Mail**: have them invite themselves, or change their address once, to see that it arrives. When it does not, the log says `code_not_sent` or
  `notice_failed` with a reason.

## After the setup

Tell the person where things are, without repeating any password.

| | On AWS | On this machine |
| --- | --- | --- |
| **Update** | `git pull && npm ci`, then B5 and B6. First read [Upgrading](docs/deploy.md#upgrading-an-older-deployment) for an update that wants another order | A backup first. Then `git pull && npm ci && npm run build:web`, and restart. The database is brought up to date at the start, and there is no way back but the backup |
| **Backups** | The database can go back to any moment of the last 7 days, and is exported every night to the data bucket under `exports/`, kept for 35 days ([more](docs/deploy.md#backups)) | The files in `~/family-backups`; `exports/` in the data folder helps against a mistake, not against a broken disk |
| **Nobody can sign in** | [A lost phone](docs/deploy.md#when-the-only-administrator-loses-their-phone) | [When somebody cannot get in](docs/self-hosting.md#when-somebody-cannot-get-in) |

**Undoing it on AWS.** Ask twice, and let the person run it: [docs/deploy.md](docs/deploy.md#tearing-down) has the commands. The stack is protected against
deletion, which has to be taken off first. `cdk destroy` then

- **deletes** the site itself: CloudFront, the DNS records it made, the certificate, the API and its functions with their logs, the firewall, the
  alarms, the budget, and the bucket with the web pages;
- **keeps** the family's data: the database cluster, the data bucket (pictures, uploads, exports), the archive bucket (saved sources), the
  DynamoDB table and the user pool with the accounts. They go on being billed by size until somebody deletes them by hand, and a new deploy does not pick them up;
- does not touch the hosted zone, the domain or `CDKToolkit`.

**Undoing it on this machine.** Make a last backup and check it, ask, stop the site, remove its service if there is one, and delete the data folder.
That is all there is of it. Keep the passphrase as long as the backup.

## If you are asked to change the code

[docs/development.md](docs/development.md) has the layout, the tests and the checks. Two rules matter most: **TypeScript only**, and **no real family's data in
the repository**: no name, place, address, domain or account of anybody's, in tests and examples too. `npx tsx scripts/check-public.ts` enforces both.
Before you commit, `npm run typecheck`, `npm run test:tools` and that check have to pass.
