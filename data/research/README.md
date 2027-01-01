# Research lists

What the Observatory's **Research** menu shows beside the journal articles.

| File | Page | Kept by |
|---|---|---|
| `thinktanks.json` | Think tanks | hand |
| `outlets.json` | the blogs and opinion pages the Commentary page is read from | hand |
| `commentary.json` | Commentary: titles of blog posts and opinion pieces, each with the link to its source | `scripts/collect_research.py` |
| `microdata.json` | Microdata | hand |
| `latest.json` | latest titles of the think tanks | `scripts/collect_research.py`, twice a day (`.github/workflows/research.yml`) |

Rules the lists follow:

- Alphabetical order. A listing is not a ranking or an endorsement, and the pages say so.
- A founding year or price is written only when it was checked against a public source; `checked` is the day of the check.
- Commentary shows titles, never people: no author names are collected, and a blog is named by its address. A piece from a news
  outlet is listed when the outlet files it as opinion, a column or a blog and its title is about the economy.
- A price is shown only where the holder of the data publishes one. Otherwise the entry says that it is not published.
- `latest.json` holds titles, links and dates from each site's own feed, nothing else. Vacancies, calls and spam are left out.
  `"titles": false` on an institute keeps its feed off the page (used when a feed carries posts that are not the institute's).
- To add an institute, add an entry to `thinktanks.json`; to add a blog or an outlet's opinion page, add it to `outlets.json`.
