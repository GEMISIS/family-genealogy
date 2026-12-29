# Your first run: from nothing to a tree with you in it

This is for someone who has no family tree yet, no research files, and perhaps no AWS account. It ends with you signed in
on your own address, as the first person in your tree. Everything about running the site afterwards is in [deploy.md](deploy.md).
(Without AWS, on a machine of your own: [self-hosting.md](self-hosting.md).) An AI coding agent can go through this with you:
point it at [AGENTS.md](../AGENTS.md).

The order matters. Each step needs the one before it:

1. [An AWS account and the command line](#an-aws-account-and-the-command-line)
2. [A domain](#a-domain) (the only step that may have to wait: name servers take from minutes to two days)
3. [The settings and the deploy](#the-settings-and-the-deploy)
4. [The first administrator](#the-first-administrator)
5. [Add yourself, then your family](#add-yourself-then-your-family)
6. [Email](#email): nothing to do on the first day; one request to AWS when you like

What it comes to a month is under [What it costs](#what-it-costs).

The AWS console (its web pages) is renamed and rearranged from time to time. Where a button has another name than here, look
for the thing itself: the **user pool id**, the group called **`admins`**, the four **name servers**.

## What it costs

An estimate for a small family (up to about 200,000 requests a month), from Amazon's public prices for us-east-1 as read on
December 27th, 2026. They change: look at the pages linked here before you rely on them.

| | A month |
| --- | --- |
| [Web firewall](https://aws.amazon.com/waf/pricing/) (`webFirewall: false` leaves it out) | about $7.10 (about $7.40 from February 1st, 2027) |
| [Route 53](https://aws.amazon.com/route53/pricing/), the hosted zone | $0.50 |
| [Database](https://aws.amazon.com/rds/aurora/dsql/pricing/) (Aurora DSQL) | the first 100,000 units of work and 1 GB are free every month; its backups are billed by size |
| [Sign-in](https://aws.amazon.com/cognito/pricing/) (Cognito) | free up to 10,000 people a month |
| CloudFront, API Gateway, Lambda, S3, email | paid by use, which for a family's site is small; pictures and saved pages are billed by the gigabyte |

Together about $8 a month with the firewall, and about $1 without it. The domain itself is paid by the year and depends on its ending. What a flood of requests could cost, and how to cap it, is in
[deploy.md](deploy.md#the-firewall).

## An AWS account and the command line

1. Create an account at <https://aws.amazon.com/>. It asks for a payment card. Use an email address that does not belong
   to the domain you are about to use for the site: if the account is ever closed, mail to that domain stops with it.
2. Protect the first user (the *root user*) with a second factor: in the console, your account name at the top right →
   **Security credentials** → **Assign MFA device**.
3. Install [Node.js](https://nodejs.org/) 26 or newer and the
   [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), version 2.
4. Sign the command line in, under a name of your own for this deployment (a *profile*; here `family`):

   ```sh
   aws login --profile family          # opens the browser; choose us-east-1 when it asks for a region
   aws sts get-caller-identity --profile family
   ```

   The second command prints the 12-digit account id, which goes into the settings below. `aws login` needs version 2.32 of
   the AWS CLI or newer and lasts at most 12 hours. An access key (`aws configure --profile family`) or IAM Identity Center
   (`aws configure sso`) works as well. The user needs administrator rights, for the deploy makes roles, a database and DNS
   records.

The site lives in one region, **us-east-1** (N. Virginia), because the certificate of a CloudFront site has to be there.
When you look for something in the console, check that **N. Virginia** is chosen at the top right.

## A domain

**The site needs a domain of its own.** It cannot run on the address that CloudFront gives out (`….cloudfront.net`): the
sign-in, the emails and the certificate are all made for your domain. What the deploy needs is a *public hosted zone* in
Route 53, the DNS service of AWS, in the same account. You make the zone; the deploy fills it:

| The deploy writes into the zone | For |
| --- | --- |
| one record that proves the domain is yours (`_….<domain>`, a CNAME) | the certificate, made and renewed by itself |
| one address record (`<domain>`, an alias) | the site |
| three records under `_domainkey.<domain>` (CNAMEs) | email from your domain, signed (DKIM) |

It touches nothing else in the zone. Choose the case that is yours.

### (a) You have no domain: register one in Route 53

1. In the console open **Route 53** → **Domains** → **Registered domains** → **Register domains**.
2. Type the name you want, **Search**, select it, **Proceed to checkout**. The yearly price is shown; it depends on the
   ending (`.org`, `.family`, …) and cannot be refunded. AWS credits do not pay for it.
3. Give your contact details and leave **privacy protection** on, so that they are not public. Submit.
4. AWS sends an email to check your address. Follow its link: a domain whose owner does not is switched off after a while.
5. Wait until **Domains** → **Requests** says that it is done. It is often minutes and can be a day or more.

Registering makes the hosted zone for you and points the domain at it. In the settings, `domainName` and
`hostedZoneName` are both the domain (`example.org`), or `domainName` is a name inside it (`family.example.org`) and
`hostedZoneName` stays `example.org`.

### (b) You have a domain somewhere else, and its DNS can move

Do this when the domain is not used for anything else, or when you are ready to copy its records. **Moving the name servers moves
everything the domain does, mail and other sites included**: copy those records into the new zone first, or use (c).

1. **Route 53** → **Hosted zones** → **Create hosted zone**. Domain name: your domain. Type: **Public hosted zone**.
2. Open the zone. Its details (**Hosted zone details** → **Name servers**, and the record of type **NS**) list four names
   such as `ns-123.awsdns-45.org`.
3. At the company where the domain is registered, find **Name servers** (sometimes *DNS* or *Delegation*), choose your own or
   *custom* name servers, and enter those four in place of all that are there. Leave the zone's own NS and SOA records alone.
4. Wait, and look: `dig +short NS example.org` prints the four names once it has worked.

### (c) The DNS of your domain stays where it is: hand over one name under it

The site gets a name such as `family.example.org`; the rest of `example.org` does not change.

1. **Route 53** → **Hosted zones** → **Create hosted zone**, with the *whole* name: `family.example.org`. Public.
2. Copy its four name servers.
3. Where the DNS of `example.org` is kept (the company's DNS page), add records of type **NS** with the name `family` and
   those four values: one record with four values, or four records, as the page wants it. Remove any other record named `family`.
4. Look: `dig +short NS family.example.org` prints the four names.

In the settings `domainName` and `hostedZoneName` are both `family.example.org`.

### How long it takes, and how to look

A new name is usually visible within minutes. A change of name servers can take up to two days, because other computers
remember the old answer for as long as it told them to. Ask a public server and not the one at home:

```sh
dig +short NS family.example.org @1.1.1.1
```

(Without `dig`: `nslookup -type=NS family.example.org 1.1.1.1`.)

**Wait for it before you deploy.** The certificate is proved by a record in the zone. While the world does not ask your zone,
nobody can see that record, and the deploy stands still until AWS gives up on the certificate after 72 hours.
`npm run deploy` therefore looks first and stops with the reason when

- there is no public hosted zone of that name in the account, or more than one,
- the public DNS names no name servers for it, or others than the zone's own (it prints the four to enter),
- a CAA record of the domain forbids Amazon to issue the certificate,
- the zone was deleted and made again since an earlier try, and CDK still remembers the old one,
- CDK has not been bootstrapped.

If you did deploy too early, correct the name servers and leave the deploy running: it goes on by itself once the record can be
seen. Two zones of the same name are the usual reason when it "should work": the registrar points at one, the records are
in the other.

## The settings and the deploy

```sh
git clone <this repository> && cd <its folder>
npm ci
cp infra/config.example.json infra/config.json
```

Fill in `awsProfile`, `account`, `domainName`, `hostedZoneName` and `siteTitle` in `infra/config.json`; the rest can stay as
it is ([every field](#the-settings)). The file is ignored by git. Then, once for the account:

```sh
cd infra
npx cdk bootstrap "aws://$(aws sts get-caller-identity --profile family --query Account --output text)/us-east-1" --profile family
cd ..
```

And the site itself:

```sh
npm run deploy                       # checks, builds, shows what it will make, and asks before it makes it
npx tsx scripts/db-migrate.ts        # the tables, and the general history (wars, events) that every site starts with
```

The first deploy takes 10 to 20 minutes. Until the second command has run, the site opens and signing in answers "Something
went wrong". That is all there is to load: your record starts empty.

### The settings

Every field of `infra/config.json`. The first six are what a new site needs; leave the rest as they are.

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
| `emailViaSes` | `false` at first: Cognito sends the registration codes, the second step is an authenticator app, and you pass invite links on yourself. `true` once Amazon SES has verified the domain and granted production access: all mail then comes from your domain, everyone proves their mailbox with an emailed code and then chooses between codes by email and an app, and the site sends invitations ([how](#email)) |
| `webFirewall` | `true`: a web firewall limits how many requests one address may make, so that one stranger cannot keep the family out. **About $7 a month**, most of what a small site costs. `false`: no such cost and no such limit |
| `apiMaxConcurrency` | A cap on how many requests are worked on at once, and so on what a flood can cost: 10 to 1000. Leave it `null` until you have read your account's own limit, or the deploy fails ([what to choose](deploy.md#the-firewall)) |
| `dbRecoveryDays` | How many days back the database can be restored to any moment, 0 to 35. The backup is billed |
| `budgetUsd` | A monthly budget for the whole AWS account that warns, and stops nothing |
| `alertEmail` | Who is told when the budget is passed, something fails or an email comes back. Empty: nobody |
| `memberChanges` | `at-once`: what a relative you have confirmed changes by hand shows straight away, on any page; it is in the change log, where you can undo it. Only a picture of somebody who has an account waits, for them or for you, and only an administrator removes a person. `approve-first`: changes wait for the person or for you |
| `offline` | `false`. `true` is for tests without AWS |

## The first administrator

Nobody can register without an invitation, and only an administrator can invite. So the first account is made from outside the
site, by you, with your AWS access.

### With one command

```sh
npx tsx scripts/create-account.ts you@example.org --admin
```

It makes the account in the *user pool* (Amazon Cognito, which keeps the passwords), puts it into the `admins` group, and
says what comes next. AWS emails you a temporary password that works for one day; look in the spam folder too. Run the
command again for a new one. Go on at [Signing in for the first time](#signing-in-for-the-first-time).

### Or in the AWS console

The same by hand:

1. Open **Amazon Cognito** in the console, with the region **N. Virginia** (`us-east-1`), → **User pools**.
2. Find the site's pool. A new account has only one. If there are several, the right one has the id that the deploy printed as
   **`UserPoolId`** (it begins with `us-east-1_`; also in `infra/cdk-outputs.json`, and in the console under
   **CloudFormation** → **FamilyHistoryStack** → **Outputs**). Its name begins with `Auth`.
3. In the pool open **Users** → **Create user** and choose:
   - **Invitation message**: *Send an email invitation*;
   - **Email address**: yours, and tick **Mark email address as verified** (a forgotten password can only be reset
     by email when this is ticked);
   - leave the phone number empty;
   - **Temporary password**: *Generate a password*.

   Then **Create user**. The list shows it with the status *Force change password*: that is right.
4. Open the new user, and under **Group memberships** choose **Add user to group** → **`admins`** → **Add**. (Or: **Groups** →
   **admins** → **Add user to group**.) Being in this group *is* being an administrator; there is nothing to set anywhere else.

If you forget step 4, you can sign in, and the site asks you who you are as it does everybody else, with no admin pages.
Add yourself to the group, sign out and in again.

The database needs nothing from you: the site makes the account's row there at the first sign-in.

### Signing in for the first time

1. Open `https://<your domain>/login`, and sign in with your email address and the temporary password. The site
   asks for a password of your own: at least 10 characters with a capital, a small letter and a digit.
2. The second step. On a new site it is an authenticator app: scan the square code with one on your phone (Google Authenticator, Microsoft
   Authenticator, 1Password, Authy and the like all do) and type the six digits it shows. Everyone who uses the site
   does this, until its mail goes out from your own domain ([Email](#email)). From then on it is two short pages: type in
   the code that was emailed to you, and say how you want to sign in from now on, with an app or with codes by email. If you had switched
   that on before this first sign-in, you get those two as well.
3. **Start your family tree**: the site sees that there is nobody in it and asks for your name.

Keep the phone. If you are the only administrator and lose it, the way back is by the AWS command line
([deploy.md](deploy.md#when-the-only-administrator-loses-their-phone)). A second administrator spares you that.

## Add yourself, then your family

1. **Add yourself**: your name, and if you like the surname you were born with, your year of birth and your sex. You are the first
   person, and the tree is built around you.
2. A few steps follow about you (your name on the site, a picture, where you have lived). Each can be skipped.
   One question is about others: *May relatives research your branch of the family?* Your ancestors are open for research
   in any case, because the tree is built around you; the question is about you and your descendants.
3. Home shows a bare tree and what to do next. **Add your parents** opens your page with the question asked already: choose
   *They are not in the tree yet*, give a name, and the tree grows a limb. Everything else is added on a person's
   own page: **Edit** → **Add to this page** (a partner, a child, a picture, a home, an event, the life story). For each
   fact the page asks how you know; "I know this myself" is an answer.
4. **Invite a relative**: add them to the tree first, then **Admin** → **Invites**, choose them, and send them the link. It works once,
   for that person, for as many days as you say. They choose a password, set up their own second step, and are asked
   "Is this you?". Once the site's mail goes out from your own domain ([Email](#email)) it is easier still: type their email address and
   the site sends the invitation. They choose a password, type in one emailed code, say how they want to sign in from then on, and are in as themselves, with nothing for you to
   approve. You get an email when they have joined.
5. **Or invite several with one link** (**Admin** → **Invites**, a group invite). Whoever joins with it says who they are in the tree and is
   let in as that person at once. **Anyone who has the link and names a living relative without an account is in as them until you look, so give
   it only to people you would let in, with no more places and days than it needs.** You look afterwards, under **Admin** → **Identity**: yes, that
   is them; they are someone else (in the tree, or added to it); or not them, which closes the record to them. What they add waits under
   **Contributions** until you have looked at it, and follows them if you correct who they are. **Somebody who has the link and is not in the tree can add themselves to it**, as the child, partner,
   grandchild, niece or nephew of a relative who is there, and is let in the same way. The family sees them in the tree at once, with a note that nobody has confirmed it,
   until you look: yes, and the note goes; or no, and they are taken off the tree again. Somebody who can name no relative writes to you instead, and waits until you add
   them, on the same page. They fill in their name, their picture and their life meanwhile, and all of it is kept.

Home's tree draws everyone you enter. If you load research files one day ([deploy.md](deploy.md#if-you-keep-research-files)),
it draws only people the research has confirmed from then on.

**A husband's or wife's family.** Findings that relatives and their assistants send are accepted for your own ancestors at
once. For your partner's ancestors they are accepted once your partner has an account and has said yes to research, or on
the pages you change yourself: an administrator can edit every page at any time.

## Email

Four kinds of mail leave the site. On a new AWS account they behave differently:

| Mail | Sent by | On the first day |
| --- | --- | --- |
| Invitations, registration codes, password resets | Cognito's own sender, an address at `verificationemail.com` | works, for anyone, about 50 a day. Check the spam folder |
| Notices ("your password was changed") | Amazon SES, from your domain | only to addresses you have verified; the others are dropped, and nothing depends on them |
| Sign-in codes by email, as the second step | Amazon SES, from your domain | not sent until you switch it on; everyone uses an authenticator app |
| Invitations the site sends itself | Amazon SES, from your domain | not sent until you switch it on; you copy a link and send it yourself |

So the site works without doing anything here. To have all mail come from your own domain, with codes by email and
invitations sent by the site:

**1. Is the domain verified?** The deploy made the *domain identity* in SES and wrote its three DKIM records into your
hosted zone, so this happens by itself, usually within minutes. Look in the console under **Amazon SES** → **Configuration** →
**Identities**: your domain says **Verified**.

**2. Ask for production access.** A new account is in the SES *sandbox*: it sends only to addresses that have been verified one by
one, at most 200 messages a day. In the console: **Amazon SES** → **Account dashboard** → **View Get set up page** → **Request
production access**. Give

- mail type: **Transactional**;
- website URL: your site's address;
- where there is room for words: "An invite-only family history site with a few dozen members. It sends sign-in codes,
  registration codes, password resets and security notices, each to one member who has just asked for it, and invitations that an
  administrator sends to one relative at a time. No marketing, no lists. Addresses that bounce or complain are suppressed, and an
  administrator is told of each."

AWS promises a first answer within 96 hours; the author of this project waited about a day. They may write back with a question:
answer it in the same case.

**3. Switch it on.** Set `"emailViaSes": true` in `infra/config.json` and run `npm run deploy`. It checks both of the above first.
From then on everyone new proves their mailbox with an emailed code and then chooses: an authenticator app, or codes by email from then on.
Whoever has an app keeps it, and anyone can change over on their account page (and change their email address there). Then go through
[the first real invitation](deploy.md#the-first-real-invitation) once. One thing to know: somebody with codes by email only cannot reset a forgotten password alone, because the
same mailbox would open both locks. You help them with one button (**Admin** → **Accounts** → **Manage** → **Help them sign in again**).

**When mail comes back** (a mistyped address), Amazon wants you to notice. Set `alertEmail` and you are told of each:
[deploy.md](deploy.md#mail-that-comes-back).

**Before production access** you can already use SES for yourself by verifying your own address: **Amazon SES** → **Configuration** →
**Identities** → **Create identity** → **Email address**, then follow the link in the email from AWS. Do the same for each
relative who is to receive mail in the meantime. The first sign-in does not need this as long as `emailViaSes` is
`false`, because Cognito sends it. If you had switched `emailViaSes` on in the sandbox, codes for everyone else would be lost
without a word: switch it off again and deploy.
