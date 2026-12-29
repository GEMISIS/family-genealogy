# Family history

A private website for your family's history: the tree, the stories, the places and the photographs, open only to the relatives you invite.

![A family's home page, with a tree grown from their own ancestors, in front of a fan chart of the same family and beside a person's page on a phone](docs/screenshots/hero.png)

*Every person, place and picture in these screenshots is invented.*

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/home.png" alt="The home page: a tree in 3D whose limbs are the signed-in person's parents, grandparents and their parents, with the number of ancestors and generations found"><br><sub><b>Home.</b> The tree grows from whoever is signed in.</sub></td>
    <td width="50%"><img src="docs/screenshots/tree-canopy.png" alt="The canopy: a fan chart with one person at the centre and each generation of ancestors a ring further out, coloured by side of the family"><br><sub><b>The canopy.</b> Every ancestor at once.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/photos.png" alt="A family photograph open in the viewer, with a box and a name on each face and the list of who is who beside it"><br><sub><b>Photos.</b> A name on every face.</sub></td>
    <td><img src="docs/screenshots/review.png" alt="The review: a relative's suggested changes to a page, each with its value before and after, its source, and buttons to keep it or not"><br><sub><b>Review.</b> What a relative suggests, before and after.</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="36%"><img src="docs/screenshots/person.png" alt="A person's page: portrait, dates, life story with source marks, a line of their life over time, and their family at the side"><br><sub><b>A person.</b> Their life, with its sources.</sub></td>
    <td width="23%"><img src="docs/screenshots/person-phone.png" alt="The same person's page on a phone, with the line of descent from them down to you"><br><sub><b>On a phone.</b> How you are related.</sub></td>
    <td width="41%"><img src="docs/screenshots/story.png" alt="A story with its cover picture, the people in it, and small numbers in the text that lead to its sources"><br><sub><b>Stories.</b> Written by relatives, with their sources.</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="34%"><img src="docs/screenshots/places-times.png" alt="Places and times: a globe showing where the family lived in 1893, above a timeline of the family and of history"><br><sub><b>Places and times.</b> Where everyone was in any year.</sub></td>
    <td width="29%"><img src="docs/screenshots/assistant.png" alt="The account page's AI assistant tab: two connected assistants, each with a switch of its own, and the steps to connect another"><br><sub><b>Assistants.</b> Connect the one you already use.</sub></td>
    <td width="37%"><img src="docs/screenshots/dark.png" alt="The home page with its tree, in dark colours"><br><sub><b>Dark</b>, when your computer is.</sub></td>
  </tr>
</table>

## What it does

- **Private by default.** Every page is behind a sign-in with a second step. Nobody can sign up: an administrator invites each relative.
- **Nothing changes unseen.** What a relative corrects by hand shows at once and is kept in a log, where an administrator sees what is new and can
  undo nearly all of it. A picture of somebody who has an account waits for them, and only an administrator removes a person.
- **Every statement can carry its sources**, down to a single date. The site keeps its own copy of the web pages you cite, for the day
  they are gone.
- **Relatives can bring their own AI assistant.** It connects through a standard connector (MCP), sees what that relative may see, and
  proposes. That relative or an administrator decides, unless the relative lets that assistant make changes itself.
- **As tangled as real families are.** One site takes the families of everyone who married in, second marriages, step-families and
  adoptions, branches that never meet, even a family with no tie to yours. Each person sees it from where they stand.
- **It is yours.** It runs in your own AWS account or on your own machine, and you can export the whole record whenever you like.

Everyone you invite can read the whole record, so two groups that should not see each other's need a site each. It is comfortable with
tens of thousands of people; a hundred thousand is too many.

## Try it

With [Node.js](https://nodejs.org/) 26 or newer, in a copy of this repository:

```sh
npm ci
npm run dev
```

Open <http://localhost:8787> and sign in with the address and password that the terminal prints on the line `admin login`. The site asks
for a code, which the terminal prints too. You are Owen Rowan, administrator of a family that never was. Look around and change
things: it is all in memory, and gone when you stop the server.

## Set it up

**On AWS.** Nothing to keep running: backups, HTTPS and mail are taken care of. You need an AWS account and a domain. It costs
about $8 a month for a family's site, most of it a web firewall you can leave out
([what it costs](docs/first-run.md#what-it-costs), as of December 27th, 2026). **[Set it up on AWS](docs/first-run.md)**, step by step from
no account at all.

**On your own machine.** A home server, a small rented machine or a NAS, with Node.js and nothing else: no containers, and no
monthly bill beyond the machine itself. In return HTTPS and backups are yours to look after, and email needs a mail server you can use.
**[Set it up on your own machine](docs/self-hosting.md)**.

## Or let your AI agent set it up

A coding agent such as Claude Code or Codex can do either with you. It asks what it needs to know, and stops for your yes before
it makes anything that costs money. Open it in a copy of this repository and paste one of these:

```
Read AGENTS.md in this repository and set up the site for me on AWS.
```

```
Read AGENTS.md in this repository and set up the site for me on this machine.
```

## More

- **Connecting an AI assistant** to a site that runs: [docs/mcp.md](docs/mcp.md)
- **If you already keep research files**, load them: [docs/research-files.md](docs/research-files.md)
- **Working on the code**: [docs/development.md](docs/development.md)

---

<sub>[MIT](LICENSE) licensed, except the two bundled fonts (SIL Open Font License, texts beside them in
[`services/api/assets/card/fonts`](services/api/assets/card/fonts)). The home-page image is a generated image by the project's author. Security
problems: this repository's Security tab, or [SECURITY.md](SECURITY.md).</sub>
