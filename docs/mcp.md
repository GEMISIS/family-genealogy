# The MCP server: connecting an AI assistant to the family record

The family-history site has an MCP server, so a relative can let their own assistant (Claude, or
any other MCP client) read the record and send in findings. It lives on the same address as the
site:

```
https://<your-site>/mcp
```

Replace `<your-site>` with the site's address everywhere below. The same URL is shown, with a copy
button, on the **Account** page of the site.

Everything here needs an account on the site. The server gives an assistant exactly what the
signed-in relative can see, and nothing an administrator can do.

## What the server offers

Thirty-three tools. Twenty-four only read; nine write, and none of those changes the record.

| Tool | What it does |
|---|---|
| `search_people` | Find people by name or place (birth and married surnames both match), optionally only within one person's ancestors or descendants, and by surname, place, years of birth or death, war, journeys, a life story or pictures. |
| `get_person` | One person's full profile: names, dates and places, the life story, timeline, research notes, family (marriages that ended say how), journeys, service, pictures and every numbered source the profile cites, with a plain list of what is missing, unsourced or disputed (`gaps`). A very long profile is shortened unless `full` is asked for. |
| `get_person_records` | What is behind a person's page: work, military records, milestones (offices, court cases, land), names, records that disagree, ties to other people, records of the enslaved, pictures, places and the sources of each family link. |
| `get_ancestors` / `get_descendants` | A person's tree upwards or downwards, nearest generation first. Ancestors reached only through an unproven link are marked as such. |
| `list_highlights` | Threads worth pulling, computed from the record: emigrations, soldiers, the earliest ancestors, offices and court cases, long lives, large families, chapters, trails that can still be followed, surnames, birthplaces. |
| `list_under_researched` | Who to dig into next: people ranked by how thin the research on them is, how close they are to you and how likely records survive, each with the reasons and the next call. |
| `find_relationship` | How two people are related, in both directions, with the people linking them. |
| `list_branches` | An overview of the record and the branches it is organised into. |
| `get_story` | The family's stories (chapters): the list, or one as its markdown document with its `version`, the people, pictures, places, journeys and sources it points at. |
| `list_story_pitches` | Your own story ideas and where each stands, and every accepted idea nobody has written yet. |
| `search_sources` | Search the numbered sources (census returns, registers, obituaries, …), or read them by number, and see who cites each one. |
| `list_open_questions` | What is still unknown: open questions, rejected claims, and brick walls. |
| `birthplaces` | Where people were born, by modern country and region and by what those places were called at the time. |
| `get_research_scope` | Whether suggestions about a particular person, or up to 50 at once, are accepted (see the rule below). |
| `list_open_branches` | Where research is welcome right now. |
| `suggest_change` | Send a correction, addition, new person, photograph or story idea to the review queue. |
| `pitch_story` | Send an idea for a story (one sentence with something happening, why it is a good read, the people) to the review queue. No source is needed; saying yes only marks the idea as wanted. |
| `propose_story` | Send the draft of a new story, as one markdown document, to the review queue (optionally written from a pitch). An administrator reads it, may edit it, and publishes it or declines it. Sources are required for factual claims. |
| `update_story` | Send a new version of a story: the whole text, or `{old_text, new_text}` replacements, against the `version` that was read (refused when the story has changed since). It waits for an administrator like a new one. |
| `list_journeys` | The journeys on record (emigrations, moves, voyages, military movements): from where to where, when, by what means, and who travelled; by person, kind, years or country. |
| `get_journey` | One journey in full: travellers with role and age, stops, route, evidence, sources, places to visit and chapters. |
| `propose_journey` | Send a journey, with sources, to the review queue. Every traveller must be in research scope. |
| `propose_fact` | Send one structured record about a person (work, a milestone such as an office or a court case, military service, a battle, a name, a rival value for a fact, a tie to another person, a record of someone a family enslaved), with sources, to the review queue. |
| `list_my_suggestions` | The suggestions you have sent and what was decided. |
| `list_service` | Who served in which war (the "In uniform" page): unit, rank, dates, engagements, the record files still unread, and how sure the identification is. |
| `list_places_to_see` | Graves, monuments, battlefields, buildings and museum objects to visit, by region, with how closely each touches the family. |
| `list_actions` | The "Help wanted" list: the next steps the research needs a person for, ranked by what they would settle. |
| `get_action` | One action in full: the exact steps, what to bring back, where, the cost, and who has taken it. |
| `take_action` | Mark an action as taken in your name (or hand it back), so two people do not order the same certificate. |
| `report_action` | Send what came back from an action, with sources, to the review queue. |
| `list_walls` | The ends of line: everyone whose parents are not known, with a verdict and how much has been searched. |
| `get_wall` | The file for one of them: what is known, the records that exist, every search and its result, and the re-check list. |
| `report_recheck` | Send the result of running a re-check again, including "still nothing", to the review queue. |

Every person in a result comes with a link to their profile on the site. Lists are capped (for
example 20 people per search, 200 per tree) and say `truncated: true` when there is more.

A tool that only reads is forgiving about how it is asked: a number sent as text, an empty value, a
different word for the same argument, a page address or a full name where a person id belongs. What
was read differently is said in the answer (`argumentNotes`). The tools that write take exactly what
they describe.

### What a story is

A story is not a person's page or the life story on it. Assistants are given this guide, in the
server's instructions and in the tools that pitch and write (`STORY_GUIDE`):

What a story is: a good read for its own sake (an event, a journey, a conflict, a mystery, a turning point, or a theme across several people), told start to finish. It does not have to be about one family member or one period. A person's life details (born, married, children, died) belong on that person's page and are not a story.

1. Pitch an event, not a person. Say it in one sentence with something happening: "The Rowan brothers fought on opposite sides and came home to the same farm." If the sentence is only "the life of Ada Rowan", it belongs on her page.
2. Name what is at stake. Someone must want, risk, lose or discover something: a journey, a quarrel, a disaster, a mystery, a hard choice, or a theme that links several people.
3. Open on the moment: the scene, object or question that makes a reader curious. Never open with a birth date, a parentage or a description of the records.
4. Stay with one story to the end: beginning, turn, outcome. When it is over, stop. Do not go on to the ancestors, the in-laws or the next generation.
5. Leave profile facts on the profile. Cut lists of children, burial places, addresses and causes of death unless the plot needs them. Include only people who do something in the story, and give a kinship label once at most.
6. Use only what the record supports. Never invent dialogue, feelings, motives or weather. Use exact details and short quotations from documents, and add well-known history where it helps the reader.
7. Be honest about doubt, briefly. State an important uncertainty once, in plain words ("The family said he was shot; no report has been found."). Sources go in `[^n]` marks and `sources`, not written out in the prose; evidence grades and research to-do lists do not belong in a story. If the central event is itself doubtful, tell it as a mystery or do not pitch it.
8. Make the search the story only when it has a twist ("A letter proved the Lindens and the Vosses were one family"). A list of which indexes were checked is not a story.
9. End on an outcome or an image: what changed, what was lost, what is still unanswered. Never on a to-do list.
10. Aim for 600 to 1,200 words. Ask before telling a painful story about living people or their close relatives. Name people who were enslaved or harmed as people, not as property or background. Final test: would someone outside the family read it to the end?

The text is one markdown document (the grammar: services/api/src/core/story-md.ts). Nothing an
assistant sends is published until an administrator approves it. One request to the server is at most
64 KiB, so a very long story is changed with `edits` rather than sent whole.

### Help wanted and your assistant

The help-wanted list is made of steps that research could not take on its own. An assistant can
carry out two kinds itself: `free-online-retry` (a free web page to read again) and
`sign-in-and-read`, when you are signed in to that site in a browser the assistant is using, or you
paste in what the page says. Every other kind needs you: ordering a certificate, a subscription or
a DNA test, asking a relative, visiting, telephoning. For those the assistant can explain the
steps, draft the letter or the questions, and afterwards help you write up what came back. It is
told never to report something as done that was not done.

A report is a suggestion like any other: it needs a source (for a certificate that came by post:
the office, the certificate number and the date), it is refused if the branch is closed for
research, and it waits for an administrator. Scans and photographs are attached on the site, not
through the assistant: the report form on the site shows a reference for each file you attach, and
the assistant can name that reference in `report_action`.

### Where the trail stops and your assistant

Every person at the top of a line has a file: what is known, which records exist, exactly what has
been searched and what it showed, and a short list of searches worth repeating when new material
goes online. This is the work an assistant is best at. Ask it to take the files that have not been
checked for six months, run their re-check items, and report each one. **"Still nothing" is a
useful and expected answer**: a dated note that a database was searched again and is still silent
is what the files are for. The assistant is told to read a file before researching the person (a
search logged as "nothing" was made), never to present a candidate parent as proven, and to report
a login, payment or human-check page as "needs a sign-in" or "blocked" rather than try to get past
it. Each report needs a source (for "nothing": the database searched, with the date) and waits for
an administrator like everything else.

What an assistant **cannot** do: change the record, approve anything, see anyone's account, or
use any administrator function. A suggestion sent through the assistant waits in the same queue as
one typed into the site, and nothing joins the record until an administrator approves it.

## The rule about research scope

Where research may go is decided by the family, not by whoever holds a token.

- **The direct lines are always open.** Suggestions are accepted about any direct ancestor of the
  children at the root of the tree, the husband or wife of a direct ancestor, and a direct
  ancestor's deceased brothers and sisters.
- **Any other branch is closed until someone in it opens it.** A relative in that branch registers
  on the site, links themselves to their own entry in the tree ("This is me"), an administrator
  confirms the link, and the relative switches on **research consent** on their account page. That
  opens their branch (themselves, their ancestors, their descendants, and the husbands and wives of
  any of those) to every signed-in relative and their assistants. Switching consent off closes it
  again at once.
- **Nobody can bypass this**, administrators included. A suggestion about a closed branch is
  refused with an explanation, and the assistant is told to stop researching that branch.

The assistant is instructed to call `get_research_scope` before it starts researching a person, so
it should not spend effort (or yours) on a branch that cannot accept the result.

Three more rules apply to every suggestion:

1. **Sources are required**: at least one source with a title and either a link or a full citation.
2. **Nothing is added until an administrator approves it.**
3. **For living people and children**: only published obituaries, public records and what the
   family itself supplies. No street addresses, no phone numbers, and nothing from people-search or
   social-media sites.

## Connecting

There are two ways to prove who you are:

- **Sign in through the browser (OAuth).** The assistant opens the site, you sign in as usual, and
  a page asks whether to allow that app. Nothing to copy; this is the better choice whenever the
  client supports it.
- **A personal access token.** A long random string you create on your Account page and give to
  the client. Use it for clients that cannot open a browser. Treat it like a password: it works for
  the MCP server only (not for the website), for one year, until you revoke it.

### Claude (claude.ai, the desktop app and the mobile apps): a custom connector

1. In Claude, open the connectors page (**Settings → Connectors**, or **Customize → Connectors**,
   depending on the app version) and choose **Add custom connector**.
2. Paste the server URL, `https://<your-site>/mcp`. Give it a name of your choice. No other
   setting is needed: leave the sign-in method on OAuth and do not enter a client ID or secret.
3. Choose **Connect**. Your browser opens the family-history site. Sign in if you are asked to.
4. A page titled **Connect an app** shows the app's name, the address your browser will be sent
   back to (for Claude: `claude.ai`), and what you are allowing. Check them, then choose **Allow**.
5. You are returned to Claude, and the tools appear under the connector.

On Team and Enterprise plans an organisation owner may have to add the connector first.

### Claude Code

With browser sign-in:

```bash
claude mcp add --transport http family-history https://<your-site>/mcp
```

Then start Claude Code, run `/mcp`, pick `family-history` and follow the sign-in in your browser
(or run `claude mcp login family-history` from the shell). The consent page will say the browser
is going "to an app on this device", which is Claude Code listening on your own computer.

With a personal access token instead (create it on your Account page first):

```bash
claude mcp add --transport http family-history https://<your-site>/mcp \
  --header "Authorization: Bearer <your-token>"
```

Add `--scope user` to have the server available in all your projects. Do not use
`--scope project` with a token: that writes it into a file that is meant to be shared.

### Any other MCP client

Give the client the URL `https://<your-site>/mcp` and the transport **Streamable HTTP**.

- If it supports OAuth for MCP servers, that is all: it discovers everything else from the server.
- If it does not, configure a request header `Authorization: Bearer <your-token>` with a personal
  access token.

Details for people writing or debugging a client:

- Protocol: MCP revision `2026-07-28` (stateless requests, `server/discover`), and the
  `initialize` handshake of `2025-11-25`, `2025-06-18` and `2025-03-26`. Tools only. Answers are
  `application/json` (no event streams); one JSON-RPC message per POST; `GET` is `405`.
- Authorization discovery: an unauthenticated request gets `401` with
  `WWW-Authenticate: Bearer resource_metadata="https://<your-site>/.well-known/oauth-protected-resource/mcp", scope="mcp"`.
  That document (RFC 9728) names the authorization server, whose metadata (RFC 8414) is at
  `https://<your-site>/.well-known/oauth-authorization-server`.
- OAuth 2.1 authorization code flow with PKCE (`S256` only), public clients only (no client
  secret), resource indicator `https://<your-site>/mcp` (RFC 8707), scope `mcp`. A client identifies
  itself with a Client ID Metadata Document URL or by dynamic client registration (RFC 7591) at
  `/oauth/register`.
- Redirect URIs must be `https://…`, or `http://` on `localhost`, `127.0.0.1` or `[::1]` (any
  port). Custom URL schemes such as `myapp://callback` are not accepted, so a client that can only
  receive its answer that way has to use a personal access token.
- Access tokens last one hour; refresh tokens last 60 days and are replaced at every use (using an
  old one again ends the authorization).
- Browser-based clients running on another website cannot call the server (no cross-origin access).

## Removing access

You can cut an assistant off at any time. Do it whenever you stop using a client, lose a device, or
are not sure where a token ended up.

- **An app connected by sign-in.** Open `https://<your-site>/oauth/connections` while signed in
  (the consent page links to it as **Connected apps**). Each app you have allowed is listed with a
  **Remove access** button. It stops working immediately. The same list is on your **Account** page
  under *AI assistant*. An attempt to connect that never finished (never used, and followed by a newer
  connection from the same app) is removed by itself after an hour.
  Disconnecting on the client side is good practice too (in Claude: remove or disconnect the
  connector; in Claude Code: `claude mcp logout family-history`, then
  `claude mcp remove family-history`), but only the Connected apps page guarantees the access is
  gone on the server.
- **A personal access token.** On your **Account** page, under *Personal access tokens*, choose
  **Revoke** beside the token. Give each token a label when you create it so you know which is
  which.
- **Everything at once.** An administrator can disable an account, which ends every session,
  token and connected app of that account immediately.

Access also ends by itself: an app that has not been used for 60 days has to be allowed again,
and personal tokens expire after one year.

## Good practice

- Connect assistants you trust with family information. What the assistant reads is sent to the
  company that runs it, under your agreement with them.
- Read the consent page. If a "Connect an app" page appears when you did not just start connecting
  something yourself, choose **Deny**.
- Ask the assistant to cite source numbers, and to say when something in the record is only a lead.
- Before a research session, ask it to check `list_open_branches`, so it works where findings can
  actually be accepted.
