# Running the site on your own machine

The whole site without AWS: one program on a home server, a small rented machine or a NAS, with everything it keeps in one folder.
No containers and no other services: Node.js, and a reverse proxy of your choice if the site is to be reached from the internet.
It is the same site as on AWS, from the same code: the tree, stories, pictures, invitations, a second step for everybody, share links
and AI assistants.

What you take on in exchange for having no monthly bill:

- **The machine is yours to look after**: it has to be on, updated and have room on its disk.
- **HTTPS is yours** (a few lines, [below](#https)), and so are **backups** ([one command](#backups), and somewhere else to keep them).
- **Mail needs a mail server** that takes mail for you to send on. Without one the site works, with an authenticator app for everybody
  and invite links you pass on yourself.
- One machine is one machine: when it is down, the site is.

An AI coding agent can set this up with you: point it at [AGENTS.md](../AGENTS.md).

(`npm run dev` is something else: the developers' server with an invented family, all in memory and gone when it stops.)

1. [What you need](#what-you-need)
2. [From nothing to a tree with you in it](#from-nothing-to-a-tree-with-you-in-it)
3. [HTTPS](#https)
4. [Mail](#mail)
5. [Running it as a service](#running-it-as-a-service)
6. [Backups](#backups)
7. [Updating](#updating)
8. [When somebody cannot get in](#when-somebody-cannot-get-in)
9. [Moving between AWS and a machine of your own](#moving-between-aws-and-a-machine-of-your-own)
10. [If a backup or the machine is stolen](#if-a-backup-or-the-machine-is-stolen)
11. [What is in the data folder, and what is trusted](#what-is-in-the-data-folder-and-what-is-trusted)

## What you need

- Linux or macOS with [Node.js](https://nodejs.org/) 26 or newer. (Windows has not been tried.)
- A machine with 1 GB of memory at the least, better 2. The program takes about 650 MB, and 700 MB while it opens the largest pictures it
  accepts, one after another (measured with an empty record; a large one needs more).
- Room for your pictures. An empty site takes about 150 MB on the disk, which has to be a local one: a database does not belong on a network share.
- To reach it from outside your home: a domain, and a reverse proxy that does HTTPS. To try it, or to use it on the machine itself:
  neither.

## From nothing to a tree with you in it

```sh
git clone <this repository> && cd <its folder>
npm ci

mkdir -m 700 ~/family-site                                   # the data folder: anywhere but inside the repository
cp self-host.example.conf ~/family-site/site.conf            # then look through it: every setting is explained there

npm run serve -- --config ~/family-site/site.conf            # builds the web app, makes the database and the keys, and starts
```

The settings as they come serve the site at <http://localhost:8080>, to this machine only. In a second terminal, make yourself the
first administrator:

```sh
npx tsx scripts/local-admin.ts --config ~/family-site/site.conf you@example.org
```

It prints a temporary password, once; it works for a day and is written nowhere. Then, as on any new site:

1. Open the address, sign in with it, and choose a password of your own.
2. The second step: scan the square code with an authenticator app. (With [mail](#mail) set up, type in the code that is emailed instead, and
   say how you want to sign in from then on.)
3. **Start your family tree**: add yourself, then your family ([the same as here](first-run.md#add-yourself-then-your-family)).
4. Invite relatives under **Admin → Invites**. Without mail you copy a link and send it; they choose a password and set up an app.

Ctrl-C stops the site cleanly. Everything is there at the next start, and whoever was signed in still is.

If something in `site.conf` is wrong the site says so and does not start. It also refuses what would not be safe, such as letting
other machines in over plain http. For a home network you trust, and never the internet, `ALLOW_PLAIN_HTTP=yes` permits that; it
warns at every start, since passwords can then be read by anybody on that network.

## HTTPS

The program speaks plain http, to this machine only. A reverse proxy on the same machine takes the visitors, does the encryption and
passes them on. In `site.conf`:

```sh
SITE_ADDRESS=https://family.example.org
LISTEN_HOST=127.0.0.1
LISTEN_PORT=8080
PROXY_ADDRESSES=127.0.0.1, ::1
```

`PROXY_ADDRESSES` says where the proxy's requests come from. Its word on the visitor's address is then believed (the limits against
guessing passwords are counted by address), and nobody else is served at all.

**[Caddy](https://caddyserver.com/)** gets and renews the certificate by itself. The whole `Caddyfile`:

```
family.example.org {
    reverse_proxy 127.0.0.1:8080
}
```

**[nginx](https://nginx.org/)**, with a certificate you have (from Let's Encrypt with certbot, say):

```
server {
    listen 443 ssl;
    server_name family.example.org;
    ssl_certificate     /etc/letsencrypt/live/family.example.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/family.example.org/privkey.pem;

    client_max_body_size 16m;                                   # pictures and scans are up to 15 MB

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
server {
    listen 80;
    server_name family.example.org;
    return 301 https://$host$request_uri;
}
```

With either:

- The name has to point at your line, and your router has to pass ports 80 and 443 to the machine. Pass on **no other port**, and not the
  site's own.
- The security headers come from the site; the proxy need not add any. One of them tells browsers to use https only for
  this name *and every name under it* for two years, so give the site a name of its own (`family.example.org`), not one that has plain http
  sites below it.
- Keep addresses out of the proxy's log if you can: the address of a share link (`/s/…`) is its secret.
- `PROXY_ADDRESSES` takes single addresses and private networks. The published ranges of a service in front of the site need `ALLOW_PUBLIC_PROXY_RANGES=yes`
  as well, and a firewall on the machine that passes nobody else: whoever is in the list is believed about who is visiting, and comes in without https.
- One visitor may have 50 requests under way, and a request has 15 seconds to arrive (an upload five minutes). nginx takes a request in whole before it passes it
  on, so slow visitors are its business; Caddy passes it on as it comes, and the site's own limits hold. A visitor is an IPv4 address or
  the /56 of an IPv6 one.
- A proxy on another machine: listen on an address it can reach (`LISTEN_HOST=10.0.0.5`) and name the proxy's in `PROXY_ADDRESSES`. What
  goes between the two is not encrypted: only over a network that is yours.
- Behind a second proxy or a tunnel, name both in `PROXY_ADDRESSES`; the visitor is the last address in the header that is not in the list.

AI assistants that run on their makers' servers need the address to be reachable from the internet. One on your own computer does not.

## Mail

Any server that takes mail for you to send on will do: your mail provider's, or a sending service's. In `site.conf`:

```sh
SMTP_HOST=smtp.example.org
SMTP_TLS=starttls                       # port 587; or implicit, port 465
SMTP_USER=family@example.org
SMTP_PASSWORD=<an app password>
MAIL_FROM=family@example.org
```

The connection is always encrypted and the server's certificate checked. Many providers want an *app password* here, not the one you sign in
with. `MAIL_PER_DAY` (300) stops the site before your provider does: notices, invitations and registration codes together have three fifths of it, so
that there is always some left for the codes people sign in with.

With mail set up the site works as one on AWS with `emailViaSes: true`: everyone new proves their address with a code and then chooses an app or
codes by email, the site sends invitations itself, a forgotten password can be reset (unless the mailbox is the second step as well), and people
are told when something about their account changes. Send yourself an invitation or change your address once to see that mail arrives: when it
cannot be sent, the log says `code_not_sent` or `notice_failed` with the reason in a word (`Smtp_auth_535`, `Smtp_certificate`, …).

Without mail:

- A relative registers with the link you sent and goes straight on to choosing a password. Nothing proves that the address they type is
  theirs, and nothing is ever sent there; it is only the name they sign in with.
- Whoever holds a working invite can find out whether an address has an account here, by trying to register it (each address that has none uses the invite, or
  a place of a group link, up). With mail they could not: the code would go to the mailbox. So give links to those they are for.
- Whoever joins with a group link and names a living relative without an account is let in as them at once, with or without mail, until an administrator
  looks (**Admin** → **Identity**): give one only to people you would let in. Somebody who is not in the tree can add themselves to it as the child, partner, grandchild, niece or
  nephew of a relative who is, and is let in at once too; the family sees them there, marked as not confirmed, until an administrator looks. Whoever can name no relative sees nothing of the record before an
  administrator has added them. What they can do meanwhile is fill in their own details: at most 30 homes and events and 8 pictures, 75 MB of uploads a day. It is in the data folder like
  everything else, and goes when you remove the account.
- Everybody uses an authenticator app.
- A forgotten password is yours to help with: [below](#when-somebody-cannot-get-in).
- Nobody is told by email of a changed password, a new connection or a new second step.

## Running it as a service

Build once, then run the program itself; it takes a termination signal and closes its databases before it ends. (Building again is part of
[updating](#updating).) Give it a user of its own, which owns the data folder and nothing else.

```sh
npm run build:web
```

**Linux, systemd**: `/etc/systemd/system/family-history.service`, with your own paths (`which node`):

```ini
[Unit]
Description=Family history
After=network-online.target
Wants=network-online.target

[Service]
User=family
WorkingDirectory=/opt/family-history
ExecStart=/usr/bin/node --import tsx services/api/src/disk/serve.ts --config /srv/family-site/site.conf
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
# the backups too: the running site writes them itself
ReadWritePaths=/srv/family-site /srv/family-backups

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload && sudo systemctl enable --now family-history
journalctl -u family-history -f
```

**macOS, launchd**: `~/Library/LaunchAgents/org.example.family-history.plist`, then
`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/org.example.family-history.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>org.example.family-history</string>
  <key>WorkingDirectory</key><string>/Users/you/family-history</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>--import</string><string>tsx</string>
    <string>services/api/src/disk/serve.ts</string>
    <string>--config</string><string>/Users/you/family-site/site.conf</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ExitTimeOut</key><integer>30</integer>
  <key>StandardOutPath</key><string>/Users/you/family-site/site.log</string>
  <key>StandardErrorPath</key><string>/Users/you/family-site/site.log</string>
</dict>
</plist>
```

`GET /health` answers `ok`, for whatever watches your services. The log is one JSON object to a line and holds names of events, numbers and
account ids: no address, no name, no password and nothing anybody typed.

## Backups

```sh
npx tsx scripts/local-backup.ts --config ~/family-site/site.conf --to /mnt/backup/family --keep 14
```

It asks for a passphrase and makes one encrypted file of the moment (`2026-12-27T031500Z.fhbackup`) with everything in it: the record as text, the
accounts, pictures and saved pages, the keys and the settings. The site may be running: it makes the backup itself, all tables as of one moment, and
goes on serving. The newest 14 stay.

**Write the passphrase down where the backups are not**, at least 12 characters, better a few words. Without it nobody can read a backup, you
neither, and nobody can help you.

To have it done every night, put the passphrase into a file that only the site's user can read, and name it in `site.conf`:

```sh
(umask 077; cat > ~/family-backup-words)                     # type the passphrase, Enter, Ctrl-D
BACKUP_PASSPHRASE_FILE=/home/family/family-backup-words      # in site.conf; the nightly export in the data folder is then encrypted as well
```

```
15 3 * * *  cd /opt/family-history && /usr/bin/npx tsx scripts/local-backup.ts --config /srv/family-site/site.conf --to /srv/family-backups --keep 14
```

**Then take it somewhere else**: a backup on the same disk is lost with it. Being encrypted it may lie anywhere. Something removed for good on the site
stays in the backups made before, until they go.

`--unencrypted` makes a folder of plain files instead, for somebody who encrypts them another way. Whoever can read that folder has the whole record, can
sign in as an administrator with the keys in it, and has the password of your mail server.

Is it whole? This reads all of it:

```sh
npx tsx scripts/local-backup.ts --check /mnt/backup/family/2026-12-27T031500Z.fhbackup
```

This and restoring ask for the passphrase, also when `site.conf` names its file: a backup does not know where that is. Where there is no terminal
to ask at, add `--passphrase-file ~/family-backup-words`.

**Restoring** makes a new data folder, which must be empty or not there; the old one is never touched:

```sh
npx tsx scripts/local-backup.ts --restore /mnt/backup/family/2026-12-27T031500Z.fhbackup --to ~/family-site-again
npm run serve -- --config ~/family-site-again/site.conf
```

The backup is read to its end before anything is made: with a wrong passphrase, or a file that is damaged or was changed, there is no new folder. Try it
once before you need it: change `SITE_ADDRESS` and `LISTEN_PORT` in the restored `site.conf` and it runs beside the first, with the same
people, passwords and connections. (`DATA_FOLDER` and `DATABASE_URL` are switched off in the restored settings, so that it does not lead back to
the original's data. The copy has the original's keys too, so a session of one is good at the other: do not leave one running for others to reach.)

Copying the data folder with ordinary tools is a backup only while the site is stopped.

Besides that the site writes the record as text into `exports/` in its data folder every day and keeps 35 days of it, as on AWS: help against
a mistake, not against a broken disk. (`--open <file> --to <new folder>` takes an encrypted one apart, or a backup.)

## Updating

```sh
npx tsx scripts/local-backup.ts --config ~/family-site/site.conf --to /mnt/backup/family     # first
git pull && npm ci && npm run build:web
sudo systemctl restart family-history
```

The database is brought up to date at the start. There is no way back to an older version with the same data folder: that is what the backup is for.
Once in a while the PostgreSQL inside the program moves to a new major version, which cannot read the folder of the one before. The site then says so and
does not start, and nothing is lost: restore the backup you have just made into a new folder with the new version, and use that one.
(Install with a plain `npm ci`: the program that runs the site, tsx, and the database in it, PGlite, are among the development
dependencies, which `--omit=dev` or `NODE_ENV=production` would leave out.)

### With a PostgreSQL server of your own

The database is PostgreSQL inside the program (PGlite), flushed to the disk at every commit. If you run a PostgreSQL server anyway (14 or newer), the site
can use that: an empty database whose owner it signs in as, and in `site.conf`

```sh
DATABASE_URL="postgresql://family:password@localhost:5432/family"
```

On another machine it needs `?sslmode=verify-full` at the end. Accounts, pictures and the rest stay in the data folder. Backups work the same; to restore
into a server, name a new empty database with `--database`.

## When somebody cannot get in

- **A lost phone, or a forgotten password, with mail:** an administrator opens **Admin → Accounts → Manage → Help them sign in again**. They get an
  email with a link.
- **Without mail**, or when it is the only administrator:

  ```sh
  npx tsx scripts/local-admin.ts --config ~/family-site/site.conf kin@example.org --reset-password
  npx tsx scripts/local-admin.ts --config ~/family-site/site.conf kin@example.org --reset-password --new-second-step      # their phone is gone too
  ```

  It prints a temporary password for them and signs them out everywhere. The site can be running. A lost phone alone, without mail, is also the
  button above: at the next sign-in they set up an app again.
- **Too many attempts**: ten wrong passwords from one place stop that place for a quarter of an hour, and a hundred from anywhere stop new places
  for an hour. Wherever the person has signed in from before, they still can.

## If a backup or the machine is stolen

An encrypted backup without its passphrase is of no use to anybody. If somebody may have the passphrase as well, an unencrypted backup, the data folder or the
machine itself, they have the site's keys, and with those they can sign in as anybody at the site that is still running. So, on the machine it runs on now:

1. Stop the site, and change its keys:

   ```sh
   npx tsx scripts/local-keys.ts --config ~/family-site/site.conf --rotate --new-second-steps
   ```

   Every session, every assistant's connection and token, and every link and code that is out ends at once, and everybody sets up their second step
   anew: the keys of their authenticator apps were in what was stolen. (Without `--new-second-steps` the apps go on: right when you are only being careful.)
2. Change the password of the mail server, and of the database server if you use one, and put the new ones into `site.conf`.
3. Start the site, and tell everybody to sign in soon and to choose a new password (on their account page, **Change my password**). Their old one was stolen as a hash that takes
   long to guess, but a weak one can be guessed. Without mail this matters more: until they have signed in, the password is all it takes.
4. Choose another passphrase, make a new backup, and delete the old ones.

What was in the record they have. That cannot be undone.

## Moving between AWS and a machine of your own

**From AWS to here.** The record, the pictures and the saved copies come over, and everybody stays who they are. Passwords and
authenticator apps do not, because Cognito does not give them out: everybody chooses a new password once.

```sh
# from the folder with your infra/config.json
npx tsx scripts/db-export.ts --to ~/move/record                                       # makes ~/move/record/<date>/
aws s3 sync s3://<data bucket>/media   ~/move/data/media    --profile <your profile>
aws s3 sync s3://<data bucket>/uploads ~/move/data/uploads  --profile <your profile>
aws s3 sync s3://<archive bucket>      ~/move/archive       --profile <your profile>

mkdir -m 700 ~/family-site && cp self-host.example.conf ~/family-site/site.conf       # and fill it in, mail too if you have it
npx tsx scripts/local-import.ts --config ~/family-site/site.conf --record ~/move/record/<date> --data ~/move/data --archive ~/move/archive
```

The buckets' names are in `infra/cdk-outputs.json`. The last command says what came over and how the first administrator gets a password.
With mail you then help the others with the button on **Admin → Accounts**; without it you make each of them a temporary password. Assistants
are connected again. Take the export when nobody is adding anything, and leave the old site standing until the new one has been looked through; when the
address stays the same, the last step is the domain's DNS. `~/move` holds the family's whole record: delete it afterwards.

**From here to AWS: not built.** The parts that would carry over are the same (`exports/` has the record in the same form, and the files have the same names
as in the buckets). What is missing is a script that loads the export into Aurora DSQL, which takes it in small transactions and in the
right order, and that gives every account the new id Cognito makes for it, everywhere the record names it. Until somebody writes that, a move
to AWS is a new site, with `aws s3 sync` for the files and nothing for the record.

## What is in the data folder, and what is trusted

| | |
| --- | --- |
| `site.conf` | the settings, the mail server's password among them |
| `keys.json` | what the site signs its sessions and file links with, and what the authenticator keys are encrypted with; made at the first start. The site does not start without it: it is in every backup |
| `database/` | the family record |
| `state/` | accounts (passwords as scrypt hashes, authenticator keys encrypted with `keys.json`), sessions and assistants' connections (as hashes); and `reserve`, 96 MB of nothing that is let go of when the disk is full, so that people can still sign in |
| `files/` | pictures, attachments and saved copies of cited pages |
| `exports/` | the record as text, a folder a day, or an encrypted file a day with `BACKUP_PASSPHRASE_FILE` |

When less than `KEEP_FREE_MB` (500) of the disk is left, uploads and new copies of web pages are refused and everything else goes on; at the very end the log says
`disk_nearly_full`. A PDF is always a download here (on AWS it opens in the browser, from another address than the site's).

The site believes whoever can write in this folder, and whoever can read it has everything in it: only the user the site runs as may (the site sees to
that at every start), and an encrypted disk is worth having for a machine that could be carried away. It believes the reverse proxy about who is
visiting. It believes nobody else: everything that comes over the network goes through the same checks as on AWS, and the limits that are the web firewall's
there are its own here ([docs/spec.md](spec.md#a-site-on-a-machine-of-ones-own) has the details).
