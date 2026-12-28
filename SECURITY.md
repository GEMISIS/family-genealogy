# Security

This software keeps private records about living people. If you find a way to read, change or lose something you should not be able
to, please say so privately first.

## Reporting a problem

On GitHub, open this repository's **Security** tab and choose **Report a vulnerability** (GitHub's private vulnerability reporting). Only
the maintainers can read it. Please do not open a public issue or pull request for it.

Say what you did, what happened and what you expected, and which commit you were on. The local server with the invented family
(`npm run dev`) is the best place to show it. If you cannot use GitHub's form, open an issue that says only that you would
like to report something privately, with no details.

This is a small project looked after in spare time: expect a first answer within about a week. Fixes go to the main branch; there are no
older versions that are kept up. You are welcome to be named in the fix, if you like.

Please test only against your own copy. **Every deployment belongs to a family, not to this project**: do not try things on a site that is
not yours. If you found the problem on somebody's site, tell whoever runs it as well.

## What the software promises

- Nothing of the family is served without a sign-in with a second step, except what a member shares on purpose: for four hours a share
  link shows a name, one line and one picture, and opening the page still takes a sign-in.
- An account exists only because an administrator made or invited it. Until its owner has settled who they are in the tree, it sees
  nothing of the record.
- Members suggest, and an administrator or the person concerned decides. Administrator rights are membership of one group in the user
  pool (on a self-hosted site: a mark on the account, kept where no page of the site can write it but the administrators' own).
- An AI assistant has the rights of the relative who connected it. It cannot act as an administrator unless one has allowed that
  for that assistant, and anything sent in waits for review unless the rules say otherwise.
- Uploads are never public. Pictures are written afresh before anyone sees them, without the place and time a camera
  stores in them. Stored files are handed out through links that last minutes.
- No secret is in the repository, in the stack's template or in the function's settings.

The details, with every route, are in [docs/spec.md](docs/spec.md). What the deployment can cost when it is flooded, and the limits
against that, are in [docs/deploy.md](docs/deploy.md#the-firewall).

## If you run a site

- Protect the AWS account's root user with a second factor. Whoever has the account has everything.
- On a machine of your own, the data folder is everything: shut to other users (the site sees to it), on an encrypted disk if you can, and
  its backups with a passphrase (they are encrypted unless you ask for the opposite). If either may have been stolen, change the keys
  ([how](docs/self-hosting.md#if-a-backup-or-the-machine-is-stolen)). Put a reverse proxy with HTTPS in front before anybody outside can reach it, and pass on no other port
  ([docs/self-hosting.md](docs/self-hosting.md#what-is-in-the-data-folder-and-what-is-trusted)).
- Keep `infra/config.json` and any research files out of git, and run `npx tsx scripts/check-public.ts` before you push a fork.
- Have two administrators, so that a lost phone does not lock everybody out.
- Update now and then: `git pull`, `npm ci`, `npm run deploy`, `npx tsx scripts/db-migrate.ts`; on a machine of your own
  [these steps](docs/self-hosting.md#updating).
