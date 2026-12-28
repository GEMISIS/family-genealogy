# Keeping your research in files

**You do not need this.** A tree is made on the site, by you and your relatives ([first-run.md](first-run.md)). This is for a family
whose research is already in files, or that wants to do it there, with tools of its own: a build merges the files into one record,
and an import loads that into the site's database. Approved changes on the site stay when the files are imported again.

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
  photos/p/, photos/manifest.json    or pictures ready-made, with the list of who and what is in each
  archive/                           a saved copy of every cited source (tools/archive.ts)
```

A ready-made picture is a file in `photos/p` that the manifest names as `p/<name>`. A name is lower-case letters,
digits, `-` and `_` (the first a letter or a digit), at most 64 of them, then `.jpg`: `p/mill-house_1890.jpg`. The build
refuses any other name, and says which file.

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
   | `publicCheck.allow` | Ordinary words that `scripts/check-public.ts` may let pass although a surname or a town of yours is spelt the same ("Page", "North") |

3. Put your tree into `research/_baseline/`: the two JSON files, written by a small importer of your
   own from whatever form your tree is in. An importer reads the other file as data and never runs
   it: a web page's script run on your machine can do whatever you can, your AWS sign-in included.
4. Build and look:

   ```sh
   npm run rebuild                  # or: npx tsx tools/build.ts  (data only)
   npm run dev                      # serves your workspace when ./family-history exists
   ```

## Load it into your site

After the site is deployed and its database migrated ([first-run.md](first-run.md#the-settings-and-the-deploy)):

```sh
npm run rebuild                             # the files into one record
npx tsx scripts/import-workspace.ts         # the record into the database   (--dry-run shows what would change)
npx tsx scripts/publish-data.ts             # the pictures
npx tsx scripts/sync-archive.ts             # the saved copies of sources
npx tsx scripts/create-account.ts you@example.org --admin --person <your person id>
```

[deploy.md](deploy.md#if-you-keep-research-files) says what each does, what they never touch, and how to carry approved changes
back into the files. The people at the root (`rootIds`) are then who the tree is built around, and everyone descended from their
ancestors is placed by them.

Do not load files over a tree that has already grown on the site without a dry run first: the import adds the people of the files,
and someone who is in both under different ids is then there twice (an administrator can merge the two).

## Before you push

A private record beside the code must not get into the repository. `family-history/`, `family.config.json` and
`infra/config.json` are ignored by git, and `npx tsx scripts/check-public.ts` looks at exactly the files git would commit and
fails if any of them contains a person's name, a surname, a person or branch id, or a town, county or burial
ground from the private record; the deployment's domain; an AWS account id; an email address outside the documentation
domains; anything shaped like a secret; or a JavaScript, Python or shell file. To have git run it for you:

```sh
printf '#!/bin/sh\nexec npm run --silent check-public\n' > .git/hooks/pre-push && chmod +x .git/hooks/pre-push
```
