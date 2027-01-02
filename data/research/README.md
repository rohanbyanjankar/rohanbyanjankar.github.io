# Research lists

What the Observatory's **Research** menu shows beside the journal articles.

| File | Page | Kept by |
|---|---|---|
| `thinktanks.json` | Think tanks | hand |
| `outlets.json` | the blogs and the outlets' opinion pages that titles are read from | hand |
| `commentary.json` | titles of blog posts (the Blogs page) and of op-eds (the News page, subject Opinion), each with the link to its source | `scripts/collect_research.py` |
| `microdata_catalog.json` | Microdata: every study on Nepal in the catalogues of NSO, the World Bank, FAO, UNHCR and IHSN | `scripts/collect_microdata.py` |
| `microdata.json` | Microdata: NSO's access rules, and the short list used until the catalogues have been read | hand |
| `latest.json` | latest titles of the think tanks | `scripts/collect_research.py` |

Rules the lists follow:

- Alphabetical order. A listing is not a ranking or an endorsement, and the pages say so.
- A founding year or price is written only when it was checked against a public source; `checked` is the day of the check.
- Commentary shows titles, never people: no author names are collected, and a blog is named by its address. A piece from a news
  outlet is listed when the outlet files it as opinion, a column or a blog and its title is about the economy.
- A price is shown only where the holder of the data publishes one. Otherwise the entry says that it is not published.
- `latest.json` holds titles, links and dates from each site's own feed, nothing else. Vacancies, calls and spam are left out.
  `"titles": false` on an institute keeps its feed off the page (used when a feed carries posts that are not the institute's).
- To add an institute, add an entry to `thinktanks.json`; to add a blog or an outlet's opinion page, add it to `outlets.json`.

All of it is collected by `.github/workflows/research.yml`, which the update scheduler starts twice a day (job `research` in `config/update-jobs.json`; the Administrator page can run it or change its times).

## Researcher ranking (pilot, shown only to administrators)

`researchers.json` is the register kept by hand: the rules, the journal weights, the top domestic journals, and the
researchers the administrator has confirmed (with the id of their Google Scholar profile). `researchers_pilot.json` is
built by `scripts/collect_researchers.py` (workflow "Researcher measures (pilot)"). Only Google Scholar's citation
counts enter the ranking; a researcher is ranked once a person has saved their Scholar profile page and uploaded it to
`scholar_saved/` (Google Scholar is not read automatically; the figures read from the pages are kept in
`scholar_pages.json`). For each paper: citations x (1 - self-cited share) x journal weight / authors,
with the self-cited share measured in OpenAlex. Every paper's line is kept in the file. It needs the repository secret
`OPENALEX_API_KEY`. Nepali origin is never guessed from a name: it is entered in the register.
