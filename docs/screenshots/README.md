# The screenshots

Everyone and everything in these pictures is invented: the people, the towns, the letters, the records and the
photographs. The "photographs" are drawings made by code (simple shapes, a sepia or faded tone and some film grain).
No picture of a real person was used.

## The family shown

An invented family of 5,000 people, made the way `scripts/invent-tree.ts` makes one, and then dressed up in a scratch
folder outside the repository:

- the nearest generations have the names and towns of the sample family in `sample/`;
- further back, each couple has parents of its own, and some lines stop, so that the fan chart looks like a real one;
- about 430 drawn pictures, a longer life story for Abel Rowan, and the story "The mill town", both with sources.

That workspace is not in the repository, so new screenshots will show other people. A plain invented tree gives the
same pages (README.md, "Run it locally with the sample family"):

```sh
npx tsx scripts/invent-tree.ts --people 5000 --seed 4 --out /tmp/invented
npx tsx tools/rebuild.ts /tmp/invented
FH_WORKSPACE=/tmp/invented FH_DEV_ADMIN_IS=root-father npm run dev
```

## The pages

Taken in headless Chrome from the local server, signed in as the administrator, with the first-sign-in questions
answered and the account's name set on the account page. Wide pictures: a window 1440 pixels wide at double density,
scaled to 1600. Phone pictures: 390 × 844 at double density. All are saved with a reduced palette, under 400 kB each.

| File | Page | Window height |
|---|---|---|
| `home.png`, `dark.png` | Home, once the tree has grown; `dark.png` with the system's dark theme | 1090 |
| `home-phone.png` | Home | phone |
| `tree-canopy.png`, `tree-pedigree.png` | Tree, its two drawings | 930, 880 |
| `person.png` | A person's page | 1960 |
| `person-phone.png` | The same page, with "Family tree: from Abel down to you" opened | phone |
| `places-times.png` | Places and times, the year set to 1893 | 1190 |
| `story.png` | A story | 1672 |
| `photos.png` | Photos, a picture opened, "Show names" on | 900 |
| `review.png` | Admin, Review queue, the review of three changes a relative sent | 960 |
| `assistant.png` | Account, "AI assistant", with two connected assistants | 1434 |
| `edit-phone.png` | A person's page being edited: date and place of birth | phone |
| `hero.png` | `tree-canopy.png`, `home.png` and `person-phone.png` laid out on one page | 1600 × 960 |

One thing was changed for the picture: in `assistant.png` the address to paste reads `https://family.example.org/mcp`
where the local server shows its own `localhost` address.
